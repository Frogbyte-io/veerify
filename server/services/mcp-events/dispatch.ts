/**
 * The `mcp:events` job (every minute): turns new Inbox messages, assignments, task activity, comments, feedback and
 * due dates into deliveries for the matching subscriptions, then delivers them (Standard Webhooks signed, retried
 * with backoff, 410/413 drop the event). Access is checked when an event is queued and again just before it is sent.
 * Producers read with a keyset watermark per source, so nothing is delivered twice and history is never replayed.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { purgeUnusedDynamicClients } from '~/server/services/oauth/flow'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { feedback, project } from '~/server/database/schema/feedback'
import {
  oauthEventDelivery,
  oauthEventSubscription,
  oauthEventWatermark,
  oauthGrant,
  type OAuthEventSubscriptionRow,
} from '~/server/database/schema/oauth'
import { contact, conversation, conversationMessage } from '~/server/database/schema/support'
import {
  task,
  taskActivity,
  taskAssignee,
  taskComment,
  taskFollower,
  taskProjectSettings,
} from '~/server/database/schema/tasks'
import { isModuleEnabled, type ModuleKey } from '~/lib/modules'
import { addDays, todayInZone } from '~/lib/task-timeline'
import { formatTaskKey, PERSONAL_TASK_KEY } from '~/lib/tasks'
import { reminderSettings } from '~/server/services/tasks/reminders'
import { oauthIssuer } from '~/server/services/oauth/protocol'
import { grantCoversProject } from '~/server/services/oauth/grant-projects'
import { createLogger } from '~/server/utils/logger'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'
import { requireInboxAccess } from '~/server/utils/support-access'
import { findMcpEvent, type McpEventName } from './catalog'
import { decodeWebhookSecret, signatureHeader } from './signing'
import { decryptEventSecret, eventResolver, eventSender } from './subscriptions'
import { lockInboxMembership, lockMembership, lockProjectParents } from '~/server/services/oauth/membership-lock'
import type { ResolvedTarget } from '~/server/services/status/net'

const log = createLogger('mcp-events')
const PAGE = 500
/** Rows sent per pass; each is claimed right before it is sent. */
const PER_PASS = 50
export const MAX_ATTEMPTS = 5
/** Wait before attempt n+1 (after n failed attempts). */
export const BACKOFF_MS = [30_000, 120_000, 300_000, 600_000]
export const MAX_BODY_BYTES = 256 * 1024
/** Lease of one claimed row: DNS (5 s) and the request (10 s) finish well inside it. */
const LEASE_MS = 60_000

/**
 * What must still hold for an event: the scope, and where the resource is. `taskId` / `conversationId` /
 * `feedbackId` are resolved again before sending, so a resource that moved out of the grant is not delivered.
 */
type Check = {
  scope: string
  projectId?: string
  inboxId?: string
  personalOwnerId?: string
  taskId?: string
  conversationId?: string
  feedbackId?: string
}
type Queued = { sub: OAuthEventSubscriptionRow; sourceKey: string; data: Record<string, unknown>; check: Check }
type Grant = typeof oauthGrant.$inferSelect

const MODULE_BY_SCOPE: Record<string, ModuleKey> = {
  'inbox:read': 'supportEnabled',
  'tasks:read': 'tasksEnabled',
  'feedback:read': 'feedbackEnabled',
}

type Subscriber = Pick<OAuthEventSubscriptionRow, 'userId' | 'projectIds' | 'includePersonal'>

/**
 * Whether this subscription's user may still receive an event about this place, through this grant. A project must
 * be in the grant now and in the subscription's snapshot (a widened grant never widens an existing subscription).
 */
type Executor = Pick<typeof db, 'select'>
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function mayReceive(
  sub: Subscriber,
  grant: Grant | null | undefined,
  check: Check,
  executor: Executor = db
) {
  if (!grant || grant.revokedAt || !grant.scopes.includes(check.scope)) return false
  if (check.personalOwnerId) {
    return grant.includePersonal && sub.includePersonal && check.personalOwnerId === sub.userId
  }
  if (!check.projectId || !grantCoversProject(grant, check.projectId) || !sub.projectIds.includes(check.projectId)) {
    return false
  }
  const row = await getProjectById(check.projectId, executor)
  if (!row || !(await resolveProjectRole(row, sub.userId, executor))) return false
  if (!isModuleEnabled(row.settings as Record<string, unknown> | null, MODULE_BY_SCOPE[check.scope]!)) return false
  if (check.inboxId) {
    const canWork = await requireInboxAccess(check.inboxId, sub.userId, executor).then(
      (access) => access.capabilities.canWorkConversations,
      () => false
    )
    if (!canWork) return false
  }
  return true
}

/**
 * Where the event's resource is now: a task, conversation or feedback that was deleted, marked spam or moved is
 * checked at its current place (or not delivered at all). Null: drop the event.
 */
export async function currentCheck(check: Check, executor: Executor = db, lockTx?: Tx): Promise<Check | null> {
  // With `lockTx` (the final check before a POST): the row is share-locked until that transaction ends, so it cannot
  // move, be deleted or be marked spam before the request starts. Its project, the one the event was queued for, is
  // share-locked first, after its workspace (a deletion's order: workspace, project, then the rows its cascade
  // deletes), and the row is only returned while it is still in that project; a row that moved is not returned and
  // the event is dropped. (If the move commits while this lock waits, PostgreSQL may still keep a lock on the moved
  // row until the transaction ends, even though the rechecked predicate leaves it out of the result.)
  const expected = check.projectId ?? null
  if (lockTx && expected) await lockProjectParents(lockTx, expected)
  const run: Executor = lockTx ?? executor
  if (check.taskId) {
    const where = lockTx
      ? and(eq(task.id, check.taskId), expected ? eq(task.projectId, expected) : isNull(task.projectId))
      : eq(task.id, check.taskId)
    const query = run.select().from(task).where(where).limit(1)
    const [row] = lockTx ? await query.for('share') : await query
    if (!row || row.deletedAt) return null
    return row.projectId
      ? { scope: check.scope, taskId: row.id, projectId: row.projectId }
      : { scope: check.scope, taskId: row.id, personalOwnerId: row.ownerUserId ?? '' }
  }
  if (check.conversationId) {
    const where =
      lockTx && expected
        ? and(eq(conversation.id, check.conversationId), eq(conversation.projectId, expected))
        : eq(conversation.id, check.conversationId)
    const query = run.select().from(conversation).where(where).limit(1)
    const [row] = lockTx ? await query.for('share') : await query
    if (!row || row.deletedAt || row.spamAt) return null
    return { scope: check.scope, conversationId: row.id, projectId: row.projectId, inboxId: row.inboxId }
  }
  if (check.feedbackId) {
    const where =
      lockTx && expected
        ? and(eq(feedback.id, check.feedbackId), eq(feedback.projectId, expected))
        : eq(feedback.id, check.feedbackId)
    const query = run.select().from(feedback).where(where).limit(1)
    const [row] = lockTx ? await query.for('share') : await query
    if (!row) return null
    return { scope: check.scope, feedbackId: row.id, projectId: row.projectId }
  }
  return check
}

/** Active, unexpired subscriptions for an event, with their live grants. */
async function subscribers(name: McpEventName, filter?: { userIds?: string[] }) {
  const conditions: SQL[] = [
    eq(oauthEventSubscription.name, name),
    eq(oauthEventSubscription.active, true),
    gte(oauthEventSubscription.refreshBefore, new Date()),
    isNull(oauthGrant.revokedAt),
  ]
  if (filter?.userIds) {
    if (!filter.userIds.length) return []
    conditions.push(inArray(oauthEventSubscription.userId, filter.userIds))
  }
  return db
    .select({ sub: oauthEventSubscription, grant: oauthGrant })
    .from(oauthEventSubscription)
    .innerJoin(oauthGrant, eq(oauthGrant.id, oauthEventSubscription.grantId))
    .where(and(...conditions))
}

async function fanOut(
  name: McpEventName,
  sourceKey: string,
  check: Omit<Check, 'scope'>,
  data: Record<string, unknown>,
  options: { userIds?: string[]; accept?: (sub: OAuthEventSubscriptionRow) => boolean; at?: Date } = {}
): Promise<Queued[]> {
  const definition = findMcpEvent(name)!
  const full: Check = { ...check, scope: definition.scope }
  const out: Queued[] = []
  for (const { sub, grant } of await subscribers(name, { userIds: options.userIds })) {
    // Events from before the subscription (re)started are never delivered.
    if (options.at && options.at.getTime() < sub.activeSince.getTime()) continue
    const wanted = (sub.arguments as { project?: string }).project
    if (wanted && wanted !== check.projectId) continue
    if (options.accept && !options.accept(sub)) continue
    if (!(await mayReceive(sub, grant, full))) continue
    out.push({ sub, sourceKey, data, check: full })
  }
  return out
}

async function enqueue(items: Queued[]): Promise<number> {
  if (!items.length) return 0
  const rows = await db
    .insert(oauthEventDelivery)
    .values(
      items.map((item) => ({
        id: `evt_${randomUUID().replace(/-/g, '')}`,
        subscriptionId: item.sub.id,
        sourceKey: item.sourceKey,
        name: item.sub.name,
        data: item.data,
        check: item.check,
        generation: item.sub.generation,
      }))
    )
    .onConflictDoNothing({ target: [oauthEventDelivery.subscriptionId, oauthEventDelivery.sourceKey] })
    .returning({ id: oauthEventDelivery.id })
  return rows.length
}

const clip = (value: string | null | undefined, length = 300) => {
  const text = (value ?? '').trim()
  return text.length > length ? `${text.slice(0, length)}…` : text
}

type Position = { t: Date; id: string }

/** Rows committed late (a long transaction) can land behind the watermark; this window is read again each pass. */
const LATE_WINDOW_MS = 2 * 60_000

/**
 * Reads a source after its watermark, oldest first, plus the last two minutes again for rows that committed late;
 * deliveries are unique per (subscription, source event), so re-reading never sends twice. The first run starts
 * now (no history).
 */
async function withWatermark<R extends { id: string; at: Date }>(
  source: string,
  read: (after: Position) => Promise<R[]>,
  handle: (row: R) => Promise<Queued[]>
): Promise<number> {
  const [mark] = await db.select().from(oauthEventWatermark).where(eq(oauthEventWatermark.source, source)).limit(1)
  if (!mark) {
    await db.insert(oauthEventWatermark).values({ source, position: new Date(), ids: [] }).onConflictDoNothing()
    return 0
  }
  const position: Position = { t: mark.position, id: mark.ids[0] ?? '' }
  let queued = 0
  // The whole late window, page by page (deliveries are unique, so rows already handled cost a lookup only). A
  // pass is capped; when it stops early, the next pass resumes where it stopped instead of starting over.
  const windowStart = new Date(mark.position.getTime() - LATE_WINDOW_MS)
  // A sweep that stopped at its cap keeps its own range (where it is, and where it ends) and finishes that range
  // first, however far the main watermark moved since: no row of it is abandoned.
  const pending =
    mark.sweep && 'end' in mark.sweep ? (mark.sweep as { t: string; id: string; end: string; endId: string }) : null
  // The ranges this pass sweeps, contiguous and in order: a saved range first, then from its end up to the current
  // watermark (which also covers this pass's late window); without one, just the late window. Pages are capped per
  // pass across all of them; a pass stopped by the cap saves the rest (up to the watermark) as the next range.
  const ranges: Array<{ from: Position; to: Position }> = pending
    ? [
        { from: { t: new Date(pending.t), id: pending.id }, to: { t: new Date(pending.end), id: pending.endId } },
        { from: { t: new Date(pending.end), id: pending.endId }, to: position },
      ]
    : [{ from: { t: windowStart, id: '' }, to: position }]
  const rangesEnd = ranges[ranges.length - 1]!.to
  let sweep: { t: string; id: string; end: string; endId: string } | null = null
  let reads = 0
  sweeping: for (const range of ranges) {
    let cursor = range.from
    const inRange = (row: R) =>
      row.at.getTime() < range.to.t.getTime() || (row.at.getTime() === range.to.t.getTime() && row.id <= range.to.id)
    for (;;) {
      const raw = await read(cursor)
      reads++
      const page = raw.filter(inRange)
      for (const row of page) queued += await enqueue(await handle(row))
      if (raw.length < PAGE || page.length < raw.length) break
      const tail = raw[raw.length - 1]!
      cursor = { t: tail.at, id: tail.id }
      if (reads >= 20) {
        sweep = { t: tail.at.toISOString(), id: tail.id, end: rangesEnd.t.toISOString(), endId: rangesEnd.id }
        break sweeping
      }
    }
  }
  if (sweep || mark.sweep) {
    await db.update(oauthEventWatermark).set({ sweep }).where(eq(oauthEventWatermark.source, source))
  }
  const fresh = await read(position)
  for (const row of fresh) queued += await enqueue(await handle(row))
  if (!fresh.length) return queued
  fresh.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const last = fresh[fresh.length - 1]!
  // Never past the server's own clock: a source time in the future (e.g. imported data) must not skip real rows.
  const now = Date.now()
  const next = last.at.getTime() > now ? { position: new Date(now), id: '' } : { position: last.at, id: last.id }
  await db
    .update(oauthEventWatermark)
    .set({ position: next.position, ids: [next.id], updatedAt: new Date() })
    .where(eq(oauthEventWatermark.source, source))
  return queued
}

/** Keyset: (createdAt, id) strictly after the position. */
function after(column: AnyColumn, idColumn: AnyColumn, position: Position): SQL {
  return sql`(${column}, ${idColumn}) > (${position.t.toISOString()}::timestamp, ${position.id})`
}

function conversationLink(conversationId: string, inboxId: string) {
  return `${oauthIssuer()}/inbox?conversationId=${encodeURIComponent(conversationId)}&inboxId=${encodeURIComponent(inboxId)}`
}
function taskLink(key: string, projectId: string | null) {
  return `${oauthIssuer()}/tasks/${encodeURIComponent(key)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`
}

async function produceInboxMessages(): Promise<number> {
  return withWatermark(
    // ingestedAt: the database clock, never a sender's Date header (v2 discards positions taken from those).
    'inbox.messages.v2',
    async (position) =>
      (
        await db
          .select({ message: conversationMessage, conv: conversation, projectName: project.name, sender: contact })
          .from(conversationMessage)
          .innerJoin(conversation, eq(conversation.id, conversationMessage.conversationId))
          .innerJoin(project, eq(project.id, conversation.projectId))
          .leftJoin(contact, eq(contact.id, conversationMessage.senderContactId))
          .where(
            and(
              eq(conversationMessage.kind, 'incoming'),
              after(conversationMessage.ingestedAt, conversationMessage.id, position)
            )
          )
          .orderBy(asc(conversationMessage.ingestedAt), asc(conversationMessage.id))
          .limit(PAGE)
      ).map((row) => ({ ...row, id: row.message.id, at: row.message.ingestedAt })),
    async ({ message, conv, projectName, sender }) => {
      if (conv.deletedAt || conv.spamAt) return []
      return fanOut(
        'inbox.message.received',
        `message:${message.id}`,
        { projectId: conv.projectId, inboxId: conv.inboxId, conversationId: conv.id },
        {
          conversationId: conv.id,
          messageId: message.id,
          project: { id: conv.projectId, name: projectName },
          subject: clip(conv.subject || '(no subject)'),
          // Never the customer's email address: a name or a neutral label (a "name" that is an address counts as none).
          senderName: clip(sender?.name && !sender.name.includes('@') ? sender.name : 'A customer', 120),
          unassigned: conv.assigneeUserId === null,
          url: conversationLink(conv.id, conv.inboxId),
        },
        {
          at: message.ingestedAt,
          accept: (sub) => {
            const assigned = (sub.arguments as { assigned?: string }).assigned ?? 'any'
            if (assigned === 'me') return conv.assigneeUserId === sub.userId
            if (assigned === 'unassigned') return conv.assigneeUserId === null
            if (assigned === 'me_or_unassigned')
              return conv.assigneeUserId === null || conv.assigneeUserId === sub.userId
            return true
          },
        }
      ).then((items) =>
        items.map((item) => ({
          ...item,
          data: { ...item.data, assignedToMe: conv.assigneeUserId === item.sub.userId },
        }))
      )
    }
  )
}

async function produceConversationAssignments(): Promise<number> {
  return withWatermark(
    'inbox.assignments.v2',
    async (position) =>
      (
        await db
          .select({ message: conversationMessage, conv: conversation, projectName: project.name })
          .from(conversationMessage)
          .innerJoin(conversation, eq(conversation.id, conversationMessage.conversationId))
          .innerJoin(project, eq(project.id, conversation.projectId))
          .where(
            and(
              eq(conversationMessage.kind, 'activity'),
              sql`${conversationMessage.metadata} -> 'change' ->> 'field' = 'assigneeUserId'`,
              sql`${conversationMessage.metadata} -> 'change' ->> 'to' is not null`,
              after(conversationMessage.ingestedAt, conversationMessage.id, position)
            )
          )
          .orderBy(asc(conversationMessage.ingestedAt), asc(conversationMessage.id))
          .limit(PAGE)
      ).map((row) => ({ ...row, id: row.message.id, at: row.message.ingestedAt })),
    async ({ message, conv, projectName }) => {
      const to = String((message.metadata as { change?: { to?: unknown } })?.change?.to ?? '')
      // Assigning yourself is not news.
      if (!to || conv.deletedAt || conv.spamAt || message.senderUserId === to) return []
      return fanOut(
        'inbox.conversation.assigned',
        `assigned:${message.id}`,
        { projectId: conv.projectId, inboxId: conv.inboxId, conversationId: conv.id },
        {
          conversationId: conv.id,
          project: { id: conv.projectId, name: projectName },
          subject: clip(conv.subject || '(no subject)'),
          url: conversationLink(conv.id, conv.inboxId),
        },
        { userIds: [to], at: message.ingestedAt }
      )
    }
  )
}

type TaskRowInfo = { task: typeof task.$inferSelect; key: string | null; projectName: string | null }

function taskData(info: TaskRowInfo) {
  const key = formatTaskKey(info.task.projectId ? (info.key ?? '') : PERSONAL_TASK_KEY, info.task.number)
  return {
    key,
    task: { key, title: clip(info.task.title), status: info.task.status, dueDate: info.task.dueDate ?? null },
    project: info.task.projectId ? { id: info.task.projectId, name: info.projectName ?? '' } : null,
    url: taskLink(key, info.task.projectId),
  }
}

function taskCheck(row: typeof task.$inferSelect): Omit<Check, 'scope'> {
  return row.projectId
    ? { taskId: row.id, projectId: row.projectId }
    : { taskId: row.id, personalOwnerId: row.ownerUserId ?? '' }
}

async function produceTaskActivity(): Promise<number> {
  return withWatermark(
    'tasks.activity',
    async (position) =>
      (
        await db
          .select({
            entry: taskActivity,
            task,
            key: taskProjectSettings.key,
            projectName: project.name,
            actor: user.name,
          })
          .from(taskActivity)
          .innerJoin(task, eq(task.id, taskActivity.taskId))
          .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
          .leftJoin(project, eq(project.id, task.projectId))
          .leftJoin(user, eq(user.id, taskActivity.actorUserId))
          .where(
            and(
              inArray(taskActivity.kind, ['created', 'assignees_changed']),
              after(taskActivity.createdAt, taskActivity.id, position)
            )
          )
          .orderBy(asc(taskActivity.createdAt), asc(taskActivity.id))
          .limit(PAGE)
      ).map((row) => ({ ...row, id: row.entry.id, at: row.entry.createdAt })),
    async (row) => {
      if (row.task.deletedAt) return []
      const info = taskData(row)
      const { key: _key, ...base } = info
      const check = taskCheck(row.task)
      const actorId = row.entry.actorUserId
      const items: Queued[] = []
      let assigned: string[] = []
      if (row.entry.kind === 'created') {
        items.push(
          ...(await fanOut(
            'task.created',
            `created:${row.task.id}`,
            check,
            { ...base, createdBy: row.actor ?? null },
            {
              accept: (sub) => sub.userId !== actorId,
              at: row.entry.createdAt,
            }
          ))
        )
        assigned = (
          await db.select({ id: taskAssignee.userId }).from(taskAssignee).where(eq(taskAssignee.taskId, row.task.id))
        ).map((a) => a.id)
      } else {
        const added = (row.entry.data as { added?: unknown }).added
        assigned = Array.isArray(added) ? added.filter((id): id is string => typeof id === 'string') : []
      }
      assigned = assigned.filter((id) => id !== actorId)
      if (assigned.length && row.task.projectId) {
        items.push(
          ...(await fanOut(
            'task.assigned',
            `assigned:${row.entry.id}`,
            check,
            { ...base, assignedBy: row.actor ?? null },
            { userIds: assigned, at: row.entry.createdAt }
          ))
        )
      }
      return items
    }
  )
}

async function produceTaskComments(): Promise<number> {
  return withWatermark(
    'tasks.comments',
    async (position) =>
      (
        await db
          .select({
            comment: taskComment,
            task,
            key: taskProjectSettings.key,
            projectName: project.name,
            author: user.name,
          })
          .from(taskComment)
          .innerJoin(task, eq(task.id, taskComment.taskId))
          .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
          .leftJoin(project, eq(project.id, task.projectId))
          .leftJoin(user, eq(user.id, taskComment.authorUserId))
          .where(after(taskComment.createdAt, taskComment.id, position))
          .orderBy(asc(taskComment.createdAt), asc(taskComment.id))
          .limit(PAGE)
      ).map((row) => ({ ...row, id: row.comment.id, at: row.comment.createdAt })),
    async (row) => {
      if (row.task.deletedAt || row.comment.deletedAt || !row.task.projectId) return []
      const followers = (
        await db.select({ id: taskFollower.userId }).from(taskFollower).where(eq(taskFollower.taskId, row.task.id))
      )
        .map((f) => f.id)
        .filter((id) => id !== row.comment.authorUserId)
      const { key: _key, ...base } = taskData(row)
      return fanOut(
        'task.commented',
        `comment:${row.comment.id}`,
        taskCheck(row.task),
        { ...base, commentId: row.comment.id, author: row.author ?? 'Someone' },
        { userIds: followers, at: row.comment.createdAt }
      )
    }
  )
}

async function produceFeedback(): Promise<number> {
  return withWatermark(
    'feedback.created',
    async (position) =>
      (
        await db
          .select({ item: feedback, projectName: project.name })
          .from(feedback)
          .innerJoin(project, eq(project.id, feedback.projectId))
          .where(after(feedback.createdAt, feedback.id, position))
          .orderBy(asc(feedback.createdAt), asc(feedback.id))
          .limit(PAGE)
      ).map((row) => ({ ...row, id: row.item.id, at: row.item.createdAt })),
    async ({ item, projectName }) => {
      const fromInbox = item.metadata?.source === 'support_conversation'
      return fanOut(
        'feedback.created',
        `feedback:${item.id}`,
        { projectId: item.projectId, feedbackId: item.id },
        {
          feedbackId: item.id,
          project: { id: item.projectId, name: projectName },
          title: fromInbox ? 'Support request' : clip(item.title),
          url: `${oauthIssuer()}/feedback/${encodeURIComponent(item.id)}`,
        },
        { at: item.createdAt }
      )
    }
  )
}

/** For each task.due_soon subscription: open tasks of its user due today or tomorrow (their time zone). */
async function produceDueSoon(): Promise<number> {
  let queued = 0
  for (const { sub, grant } of await subscribers('task.due_soon')) {
    const [owner] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, sub.userId)).limit(1)
    const today = todayInZone(reminderSettings((owner?.settings as never) ?? null).timeZone)
    const tomorrow = addDays(today, 1)
    const wanted = (sub.arguments as { project?: string }).project
    const projectIds = sub.projectIds.filter((id) => grantCoversProject(grant, id) && (!wanted || id === wanted))
    const spaces: SQL[] = []
    if (projectIds.length) {
      spaces.push(
        and(
          inArray(task.projectId, projectIds),
          sql`exists (select 1 from ${taskAssignee} where ${taskAssignee.taskId} = ${task.id} and ${taskAssignee.userId} = ${sub.userId})`
        )!
      )
    }
    if (grant.includePersonal && sub.includePersonal && !wanted)
      spaces.push(and(isNull(task.projectId), eq(task.ownerUserId, sub.userId))!)
    if (!spaces.length) continue
    const rows = await db
      .select({ task, key: taskProjectSettings.key, projectName: project.name })
      .from(task)
      .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
      .leftJoin(project, eq(project.id, task.projectId))
      .where(
        and(
          or(...spaces)!,
          isNull(task.deletedAt),
          ne(task.status, 'done'),
          gte(task.dueDate, today),
          lte(task.dueDate, tomorrow)
        )
      )
      .limit(PAGE)
    const items: Queued[] = []
    for (const row of rows) {
      const check: Check = { ...taskCheck(row.task), scope: 'tasks:read' }
      if (!(await mayReceive(sub, grant, check))) continue
      const { key: _key, ...base } = taskData(row)
      items.push({ sub, sourceKey: `due:${row.task.id}:${row.task.dueDate}`, data: base, check })
    }
    queued += await enqueue(items)
  }
  return queued
}

/** Stops subscriptions that expired or whose connection was revoked. */
async function retireSubscriptions(): Promise<void> {
  const now = new Date()
  await db
    .update(oauthEventSubscription)
    .set({ active: false, disabledReason: 'expired', updatedAt: now })
    .where(
      and(
        eq(oauthEventSubscription.active, true),
        sql`${oauthEventSubscription.refreshBefore} < ${now.toISOString()}::timestamp`
      )
    )
  await db
    .update(oauthEventSubscription)
    .set({ active: false, disabledReason: 'revoked', updatedAt: now })
    .where(
      and(
        eq(oauthEventSubscription.active, true),
        sql`exists (select 1 from ${oauthGrant} where ${oauthGrant.id} = ${oauthEventSubscription.grantId} and ${oauthGrant.revokedAt} is not null)`
      )
    )
}

/** The keys a delivery is signed with: the current secret, plus the previous one during its rotation grace. */
function signingKeys(sub: OAuthEventSubscriptionRow): Buffer[] {
  const keys: Buffer[] = []
  try {
    const current = decodeWebhookSecret(decryptEventSecret(sub.id, sub.encryptedSecret))
    if (current) keys.push(current)
    if (sub.encryptedPreviousSecret && sub.previousSecretUntil && sub.previousSecretUntil.getTime() > Date.now()) {
      const previous = decodeWebhookSecret(decryptEventSecret(sub.id, sub.encryptedPreviousSecret))
      if (previous) keys.push(previous)
    }
  } catch {
    // Unreadable secret: nothing can be signed.
  }
  return keys
}

export function nextBackoff(attempts: number): number | null {
  if (attempts >= MAX_ATTEMPTS) return null
  return BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]!
}

/** Delivers due rows. Returns how many were acknowledged. */
export async function deliverMcpEvents(): Promise<{
  delivered: number
  dropped: number
  retried: number
  failed: number
}> {
  const result = { delivered: 0, dropped: 0, retried: 0, failed: 0 }
  const send = eventSender()
  // One row at a time, claimed just before it is sent, so a lease never runs out while the row waits its turn.
  // Delivery is at least once: receivers deduplicate by webhook-id (the event id, stable across retries).
  for (let n = 0; n < PER_PASS; n++) {
    const claimToken = randomUUID()
    const row = await db.transaction(async (tx) => {
      const [due] = await tx
        .select()
        .from(oauthEventDelivery)
        .where(and(eq(oauthEventDelivery.status, 'pending'), lte(oauthEventDelivery.nextAttemptAt, new Date())))
        .orderBy(asc(oauthEventDelivery.nextAttemptAt))
        .limit(1)
        .for('update', { skipLocked: true })
      if (!due) return null
      await tx
        .update(oauthEventDelivery)
        .set({ nextAttemptAt: new Date(Date.now() + LEASE_MS), claimToken })
        .where(eq(oauthEventDelivery.id, due.id))
      return due
    })
    if (!row) break
    // Only this worker's claim may record the outcome (a slow pass never overwrites a later one).
    const finish = (set: Partial<typeof oauthEventDelivery.$inferInsert>) =>
      db
        .update(oauthEventDelivery)
        .set({ ...set, claimToken: null })
        .where(and(eq(oauthEventDelivery.id, row.id), eq(oauthEventDelivery.claimToken, claimToken)))
    const [found] = await db
      .select({ sub: oauthEventSubscription, grant: oauthGrant })
      .from(oauthEventSubscription)
      .innerJoin(oauthGrant, eq(oauthGrant.id, oauthEventSubscription.grantId))
      .where(eq(oauthEventSubscription.id, row.subscriptionId))
      .limit(1)
    const sub = found?.sub
    // A delivery queued for an earlier activation of this subscription (another grant, an old secret) is never sent.
    if (!sub || !sub.active || sub.refreshBefore.getTime() < Date.now() || sub.generation !== row.generation) {
      await finish({ status: 'dropped', lastError: 'subscription inactive' })
      result.dropped++
      continue
    }
    const queued = row.check as Check
    const check = await currentCheck(queued)
    // The payload names the resource where it was: if it moved, the payload is stale (and may name a place the
    // grant no longer covers), so it is dropped rather than re-authorized at the new place.
    const moved =
      !check ||
      (check.projectId ?? null) !== (queued.projectId ?? null) ||
      (check.personalOwnerId ?? null) !== (queued.personalOwnerId ?? null) ||
      (check.inboxId ?? null) !== (queued.inboxId ?? null)
    const wanted = (sub.arguments as { project?: string }).project
    const filtered = Boolean(wanted && check?.projectId !== wanted)
    if (moved || filtered || !(await mayReceive(sub, found.grant, check!))) {
      if (found.grant.revokedAt) {
        await db
          .update(oauthEventSubscription)
          .set({ active: false, disabledReason: 'revoked', updatedAt: new Date() })
          .where(and(eq(oauthEventSubscription.id, sub.id), eq(oauthEventSubscription.grantId, found.grant.id)))
      }
      await finish({ status: 'dropped', lastError: 'access lost' })
      result.dropped++
      continue
    }
    const keys = signingKeys(sub)
    if (!keys.length) {
      await finish({ status: 'failed', lastError: 'secret unreadable' })
      result.failed++
      continue
    }
    const body = JSON.stringify({
      eventId: row.id,
      name: row.name,
      timestamp: row.createdAt.toISOString(),
      data: row.data,
      cursor: null,
    })
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      await finish({ status: 'dropped', lastError: 'payload too large' })
      result.dropped++
      continue
    }
    // DNS first (outside any transaction): the request below connects to this checked, pinned address.
    let target: ResolvedTarget | undefined
    let resolveError: string | null = null
    try {
      target = await eventResolver()(sub.callbackUrl)
    } catch (err) {
      resolveError = (err instanceof Error ? err.message : 'could not resolve the callback').slice(0, 300)
    }
    const attempts = row.attempts + 1
    let status: number | null = null
    let error: string | null = resolveError
    // The authorization point. In one transaction: this worker still owns the claim; the subscription is still this
    // generation of this grant; the grant is live with the event's scope and the resource's project (also in the
    // subscription's snapshot); the resource is still where it was and the user can still open it. The POST then
    // starts inside that transaction, holding share locks on the subscription and grant: a disconnect, unsubscribe
    // or grant change that completes therefore always comes before any later POST, never between check and send.
    const authorizeAndSend = () =>
      db.transaction(async (tx) => {
        const [claim] = await tx
          .select({ id: oauthEventDelivery.id })
          .from(oauthEventDelivery)
          .where(
            and(
              eq(oauthEventDelivery.id, row.id),
              eq(oauthEventDelivery.claimToken, claimToken),
              eq(oauthEventDelivery.status, 'pending')
            )
          )
          .limit(1)
          .for('update')
        if (!claim) return 'lost' as const
        // Lock order everywhere: grant, then subscription (then tokens).
        const [liveGrant] = await tx
          .select()
          .from(oauthGrant)
          .where(and(eq(oauthGrant.id, found.grant.id), isNull(oauthGrant.revokedAt)))
          .limit(1)
          .for('share')
        const [liveSub] = liveGrant
          ? await tx
              .select()
              .from(oauthEventSubscription)
              .where(
                and(
                  eq(oauthEventSubscription.id, sub.id),
                  eq(oauthEventSubscription.active, true),
                  eq(oauthEventSubscription.generation, row.generation),
                  eq(oauthEventSubscription.grantId, found.grant.id),
                  gt(oauthEventSubscription.refreshBefore, new Date())
                )
              )
              .limit(1)
              .for('share')
          : []
        // Expiry against the clock after the lock waits, not the one the query was built with.
        const current =
          liveGrant && liveSub && liveSub.refreshBefore.getTime() > Date.now()
            ? { sub: liveSub, grant: liveGrant }
            : null
        if (!current) return 'stale' as const
        // Lock order after grant and subscription: the resource (share), then the person's memberships (share).
        const now = await currentCheck(queued, tx, tx)
        if (now?.projectId) await lockMembership(tx, current.sub.userId, now.projectId)
        if (now?.inboxId) await lockInboxMembership(tx, current.sub.userId, now.inboxId)
        if (
          !now ||
          (now.projectId ?? null) !== (queued.projectId ?? null) ||
          (now.personalOwnerId ?? null) !== (queued.personalOwnerId ?? null) ||
          (now.inboxId ?? null) !== (queued.inboxId ?? null) ||
          !(await mayReceive(current.sub, current.grant, now, tx)) ||
          // Expiry against the clock after the last lock wait (resource, memberships), right before the request.
          current.sub.refreshBefore.getTime() <= Date.now()
        ) {
          return 'stale' as const
        }
        await tx
          .update(oauthEventDelivery)
          .set({ nextAttemptAt: new Date(Date.now() + LEASE_MS) })
          .where(eq(oauthEventDelivery.id, row.id))
        // Once more right before the request: the subscription has not expired during the lease update.
        if (current.sub.refreshBefore.getTime() <= Date.now()) return 'stale' as const
        try {
          // Signed with the secret(s) of the row locked above: a refresh that changed the secret is honoured.
          const lockedKeys = signingKeys(current.sub)
          if (!lockedKeys.length) {
            error = 'secret unreadable'
            return 'sent' as const
          }
          // Timestamped after every lock wait, right before the request.
          const timestamp = String(Math.floor(Date.now() / 1000))
          const response = await send(sub.callbackUrl, {
            body,
            target,
            headers: {
              'content-type': 'application/json',
              'user-agent': 'Veerify-MCP-Events/1.0',
              'webhook-id': row.id,
              'webhook-timestamp': timestamp,
              'webhook-signature': signatureHeader(lockedKeys, row.id, timestamp, body),
              'x-mcp-subscription-id': sub.id,
            },
          })
          status = response.status
        } catch (err) {
          error = (err instanceof Error ? err.message : 'request failed').slice(0, 300)
        }
        return 'sent' as const
      })
    let go: 'lost' | 'stale' | 'sent' | 'send-failed'
    if (resolveError) go = 'send-failed'
    else {
      try {
        go = await authorizeAndSend()
      } catch {
        // E.g. a lock conflict: leave the row leased; a later pass retries it once the lease ends.
        continue
      }
    }
    if (go === 'lost') continue
    if (go === 'stale') {
      await finish({ status: 'dropped', lastError: 'subscription or access changed' })
      result.dropped++
      continue
    }
    if (status !== null && status >= 200 && status < 300) {
      await finish({ status: 'delivered', attempts, lastStatus: status, lastError: null, deliveredAt: new Date() })
      await db
        .update(oauthEventSubscription)
        .set({ lastDeliveredAt: new Date() })
        .where(eq(oauthEventSubscription.id, sub.id))
      result.delivered++
      continue
    }
    if (status === 410 || status === 413) {
      await finish({ status: 'dropped', attempts, lastStatus: status, lastError: `HTTP ${status}` })
      result.dropped++
      continue
    }
    const wait = nextBackoff(attempts)
    if (wait === null) {
      await finish({ status: 'failed', attempts, lastStatus: status, lastError: error ?? `HTTP ${status}` })
      result.failed++
    } else {
      await finish({
        attempts,
        lastStatus: status,
        lastError: error ?? `HTTP ${status}`,
        nextAttemptAt: new Date(Date.now() + wait),
      })
      result.retried++
    }
  }
  return result
}

/** Finished deliveries (delivered, dropped, failed) are kept this long, then deleted with their payload. */
const FINISHED_DELIVERY_RETENTION_DAYS = 7

export async function purgeFinishedDeliveries(): Promise<number> {
  const deleted = await db
    .delete(oauthEventDelivery)
    .where(
      and(
        ne(oauthEventDelivery.status, 'pending'),
        lt(oauthEventDelivery.createdAt, new Date(Date.now() - FINISHED_DELIVERY_RETENTION_DAYS * 24 * 3600_000))
      )
    )
    .returning({ id: oauthEventDelivery.id })
  return deleted.length
}

/**
 * One pass: retire, produce, deliver, then housekeeping. Producers are independent: one failing does not stop the
 * others. Housekeeping runs after delivery (so a slow purge never delays an event), and also when a step before it
 * failed (so recurring delivery errors do not let finished payloads and unused clients pile up).
 */
export async function runMcpEvents() {
  try {
    return await produceAndDeliver()
  } finally {
    await housekeeping()
  }
}

async function housekeeping(): Promise<void> {
  for (const [name, purge] of [
    ['finished deliveries', purgeFinishedDeliveries],
    ['unused dynamic clients', purgeUnusedDynamicClients],
  ] as const) {
    await purge().catch((error) =>
      log.error('MCP events purge failed', { purge: name, error: error instanceof Error ? error.message : error })
    )
  }
}

/** Tests only: runs at the start of each pass (e.g. to make it fail), or null. */
let beforePassForTests: (() => Promise<void>) | null = null
export function setBeforeMcpEventsPassForTests(next: (() => Promise<void>) | null): void {
  beforePassForTests = next
}

async function produceAndDeliver() {
  await beforePassForTests?.()
  await retireSubscriptions()
  const producers = {
    inboxMessages: produceInboxMessages,
    assignments: produceConversationAssignments,
    taskActivity: produceTaskActivity,
    taskComments: produceTaskComments,
    feedback: produceFeedback,
    dueSoon: produceDueSoon,
  }
  const produced: Record<string, number> = {}
  for (const [name, run] of Object.entries(producers)) {
    try {
      produced[name] = await run()
    } catch (error) {
      log.error('MCP event producer failed', { producer: name, error: error instanceof Error ? error.message : error })
      produced[name] = -1
    }
  }
  const delivery = await deliverMcpEvents()
  return { produced, ...delivery }
}
