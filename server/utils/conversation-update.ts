/**
 * Changing a conversation (status, priority, assignee, subject, folder, type),
 * shared by `PATCH /api/support/conversations/[id]` and the reply route, which
 * can switch the type before a reply is committed and resolve the conversation
 * after it.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import {
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  supportTag,
} from '~/server/database/schema/support'
import {
  diffConversationPatch,
  recordConversationActivity,
  recordConversationStatusEvent,
  recordMacroActivity,
  type ConversationChange,
  type ConversationPatch,
} from '~/server/utils/conversation-activity'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { helpdeskAppliesTo } from '~/server/utils/conversation-behaviour'
import { triggerAutomationEvent } from '~/server/utils/automation-engine'
import { notifyUser } from '~/server/utils/notifications'
import { resolveSlaAssignment } from '~/server/utils/sla-assignment'
import { publishConversationEvent } from '~/server/utils/support-realtime'
import { diffFolderPatch, recordFolderActivity, type FolderPatch } from '~/server/utils/support-trash'

export type ConversationRow = typeof conversation.$inferSelect

/** 409 for a new wake time on a conversation that is no longer snoozed (a reply or the wake reopened it, #39). */
export function snoozeEndedError() {
  return createError({
    statusCode: 409,
    statusMessage: 'Conflict',
    data: createErrorResponse(ErrorCode.CONFLICT, 'This conversation is no longer snoozed'),
  })
}
export type ConversationBehaviour = 'mail' | 'helpdesk'

export type ConversationUpdatePatch = ConversationPatch & FolderPatch

/** Where SLA reads run: the pool, or the caller's transaction (which must never wait for a second connection). */
type Reader = Pick<typeof db, 'select'>

const NO_SLA = { slaPolicyId: null, firstResponseDueAt: null, nextResponseDueAt: null, resolutionDueAt: null }

interface NextConversationState {
  priority: string | null
  behaviour: string
  spamAt: Date | null
  deletedAt: Date | null
}

/** The SLA columns for the conversation as it will be: the matching policy's deadlines, or none. */
async function resolveSlaColumns(
  existing: ConversationRow,
  next: NextConversationState,
  now: Date,
  includeNextResponse?: boolean,
  reader: Reader = db
) {
  const [contactRow] = await reader
    .select({ companyId: contact.companyId })
    .from(contact)
    .where(eq(contact.id, existing.contactId))
    .limit(1)
  const tags = await reader
    .select({ tagId: conversationTag.tagId })
    .from(conversationTag)
    .where(eq(conversationTag.conversationId, existing.id))
  const sla = await resolveSlaAssignment(
    {
      projectId: existing.projectId,
      inboxId: existing.inboxId,
      priority: next.priority,
      companyId: contactRow?.companyId,
      tagIds: tags.map((tag) => tag.tagId),
      start: now,
      includeNextResponse,
      conversation: { behaviour: next.behaviour, spamAt: next.spamAt, deletedAt: next.deletedAt },
    },
    reader
  )
  return sla ?? NO_SLA
}

/**
 * The column changes of turning a conversation into plain mail or a support
 * case. A support case gets the SLA that applies to it now; plain mail drops
 * every SLA field. `displayId` (the case number) never changes, so switching
 * back to mail and again to a case keeps the same number.
 */
async function behaviourSwitchColumns(
  existing: ConversationRow,
  to: ConversationBehaviour,
  next: Omit<NextConversationState, 'behaviour'> & { status: string },
  now: Date,
  reader: Reader = db
) {
  if (to === 'mail') return { ...NO_SLA, slaPausedAt: null }
  const columns = await resolveSlaColumns(
    existing,
    { ...next, behaviour: to },
    now,
    Boolean(existing.firstResponseAt),
    reader
  )
  // A pending conversation has its SLA clock paused until the customer replies.
  return next.status === 'pending' && !existing.slaPausedAt ? { ...columns, slaPausedAt: now } : columns
}

export interface BehaviourSwitchPlan {
  updates: Record<string, unknown>
  changes: ConversationChange[]
}

/**
 * What switching the conversation's type changes, or null when it already has
 * that type. Computed before a transaction (or inside one, passing it as
 * `reader`); apply it with `applyBehaviourSwitch` inside one.
 */
export async function planBehaviourSwitch(
  existing: ConversationRow,
  to: ConversationBehaviour,
  now: Date,
  reader: Reader = db
): Promise<BehaviourSwitchPlan | null> {
  const { changes, updates } = diffConversationPatch(existing, { behaviour: to }, now)
  if (changes.length === 0) return null
  const columns = await behaviourSwitchColumns(
    existing,
    to,
    { priority: existing.priority, status: existing.status, spamAt: existing.spamAt, deletedAt: existing.deletedAt },
    now,
    reader
  )
  return { updates: { ...updates, ...columns }, changes }
}

/** Write a planned type switch and its activity message, in the caller's transaction. */
export async function applyBehaviourSwitch(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  existing: ConversationRow,
  plan: BehaviourSwitchPlan,
  actorUserId: string,
  now: Date
): Promise<void> {
  await tx
    .update(conversation)
    .set({ ...plan.updates, lastActivityAt: now, updatedAt: now })
    .where(eq(conversation.id, existing.id))
  await recordConversationActivity(tx, existing.id, plan.changes, actorUserId)
}

/** Realtime and automation events for a conversation that just changed. */
export async function announceConversationUpdated(existing: ConversationRow, actorUserId: string): Promise<void> {
  await publishConversationEvent({
    type: 'conversation.updated',
    projectId: existing.projectId,
    inboxId: existing.inboxId,
    conversationId: existing.id,
  })
  await triggerAutomationEvent({
    conversationId: existing.id,
    trigger: 'conversation_updated',
    actorUserId,
  })
}

/**
 * The SLA columns an update changes, from the locked row and the change worked out from it, never from an earlier read:
 * a priority someone else set meanwhile must not get the old one's deadlines or the other way round (#241).
 */
async function slaColumnsForUpdate(
  tx: Reader,
  locked: ConversationRow,
  updates: Record<string, unknown>,
  folderChanges: { to: unknown }[],
  tagsChanged: boolean,
  now: Date
): Promise<Record<string, unknown>> {
  // Behaviour and folders after this patch, which decide whether an SLA applies.
  const next = {
    behaviour: (updates.behaviour as string | undefined) ?? locked.behaviour,
    spamAt: 'spamAt' in updates ? (updates.spamAt as Date | null) : locked.spamAt,
    deletedAt: 'deletedAt' in updates ? (updates.deletedAt as Date | null) : locked.deletedAt,
    priority: (updates.priority !== undefined ? updates.priority : locked.priority) as string | null,
  }
  if (updates.behaviour !== undefined) {
    const status = (updates.status as string | undefined) ?? locked.status
    return behaviourSwitchColumns(locked, next.behaviour as ConversationBehaviour, { ...next, status }, now, tx)
  }
  // Provider spam is created without an SLA. Taking a conversation out of Spam
  // (or Trash) without one assigns it now.
  const assignSlaOnRestore =
    folderChanges.some((change) => !change.to) && !locked.slaPolicyId && helpdeskAppliesTo(next)
  // SLA policies can match on tags. Only a reply someone still waits for gets a new next-reply deadline.
  if (tagsChanged && !assignSlaOnRestore) {
    return resolveSlaColumns(locked, next, now, Boolean(locked.nextResponseDueAt), tx)
  }
  if (updates.priority === undefined && !assignSlaOnRestore) return {}
  return resolveSlaColumns(locked, next, now, assignSlaOnRestore ? Boolean(locked.firstResponseAt) : undefined, tx)
}

/**
 * Tell someone they now own a conversation. Fire-and-forget: a notification failure must not turn a successful update
 * into a failed request, and `notifyUser` swallows its own errors. Skip it for self-assignment: they already know.
 */
export function notifyConversationAssigned(
  row: ConversationRow,
  assigneeUserId: string,
  actor: { id: string; name?: string | null }
): void {
  void notifyUser(assigneeUserId, {
    type: 'conversation_assigned',
    title: `Conversation #${row.displayId} was assigned to you`,
    body: row.subject || undefined,
    // Matches the query key `/inbox` writes when a conversation is
    // selected, so the link round-trips with the page's own URL sync.
    link: `/inbox?conversationId=${row.id}`,
    actorUserId: actor.id,
    actorName: actor.name ?? undefined,
  })
}

/** The same for several conversations given to one person at once: one notification, not one each. */
export function notifyConversationsAssigned(
  rows: ConversationRow[],
  assigneeUserId: string,
  actor: { id: string; name?: string | null }
): void {
  if (rows.length === 1) return notifyConversationAssigned(rows[0]!, assigneeUserId, actor)
  void notifyUser(assigneeUserId, {
    type: 'conversation_assigned',
    title: `${rows.length} conversations were assigned to you`,
    link: '/inbox?view=assigned-to-me',
    actorUserId: actor.id,
    actorName: actor.name ?? undefined,
  })
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Add and remove tags of the locked conversation; returns the ones that changed. `tags` are the locked tag rows, so a
 * tag that was deleted, or belongs to another project, is skipped.
 */
async function changeTags(
  tx: Tx,
  conversationId: string,
  tags: { id: string; name: string }[],
  change: { add?: string[]; remove?: string[] }
) {
  const pick = (ids: string[] = []) => tags.filter((tag) => ids.includes(tag.id))
  const add = pick(change.add)
  const remove = pick(change.remove)
  const inserted = add.length
    ? await tx
        .insert(conversationTag)
        .values(add.map((tag) => ({ id: randomUUID(), conversationId, tagId: tag.id, createdAt: new Date() })))
        .onConflictDoNothing()
        .returning({ tagId: conversationTag.tagId })
    : []
  const deleted = remove.length
    ? await tx
        .delete(conversationTag)
        .where(
          and(
            eq(conversationTag.conversationId, conversationId),
            inArray(
              conversationTag.tagId,
              remove.map((tag) => tag.id)
            )
          )
        )
        .returning({ tagId: conversationTag.tagId })
    : []
  return {
    added: add.filter((tag) => inserted.some((row) => row.tagId === tag.id)),
    removed: remove.filter((tag) => deleted.some((row) => row.tagId === tag.id)),
  }
}

/** The status a change replaced, read under its lock: what Undo puts back (#241). */
export type PreviousConversationStatus = Pick<ConversationRow, 'status' | 'snoozedUntil'>

/**
 * Apply a status/priority/assignee/subject/folder/type patch to a conversation:
 * the update, its activity messages and status event in one transaction, then
 * the realtime event, automation trigger and assignee notification. The caller
 * has already checked access and that a new assignee belongs to the project.
 */
export async function updateConversation(input: {
  existing: ConversationRow
  patch: ConversationUpdatePatch
  actor: { id: string; name?: string | null }
  /** False: the caller tells the new assignee itself (a bulk change sends one notification for all of them). */
  notifyAssignee?: boolean
  /**
   * Checked with the conversation row locked, in the update's transaction: false changes nothing (a deferred change
   * whose intent went stale, e.g. a held reply's "send and resolve", #38). A patch replaces the one asked for: the
   * part of it that still holds.
   */
  guard?: (locked: ConversationRow, tx: Tx) => Promise<boolean | ConversationUpdatePatch>
  /** Tags changed in the same transaction. */
  tags?: { add?: string[]; remove?: string[] }
  /** The macro these changes come from (#41): one activity message for all of them. */
  macro?: { id: string; name: string }
}): Promise<{
  conversation: ConversationRow
  changed: boolean
  previous: PreviousConversationStatus
  /** The tags this added. */
  addedTagIds: string[]
  /** Who was given the conversation by this change, unless they did it themselves. */
  assignedTo: string | null
}> {
  const { existing, actor } = input
  const conversationId = existing.id

  const now = new Date()
  const result = await db.transaction(async (tx) => {
    // Tags before the conversation, the order deleting a tag takes them in.
    const tagIds = [...(input.tags?.add ?? []), ...(input.tags?.remove ?? [])]
    const tags = tagIds.length
      ? await tx
          .select({ id: supportTag.id, name: supportTag.name })
          .from(supportTag)
          .where(and(inArray(supportTag.id, tagIds), eq(supportTag.projectId, existing.projectId)))
          .orderBy(asc(supportTag.id))
          .for('key share')
      : []
    // `existing` was read before this transaction. A customer reply or the snooze wake may have changed the status
    // since (#39), so the row is locked and everything is worked out from it, "nothing to change" included (#241): a
    // reopen that already happened is not recorded twice, and a new wake time never lands on a conversation that is
    // no longer snoozed.
    const [locked] = await tx.select().from(conversation).where(eq(conversation.id, conversationId)).for('update')
    if (!locked) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'Conversation not found'),
      })
    }
    const unchanged = { row: locked, previous: locked, changes: [], changed: false, addedTagIds: [] }
    const guarded = input.guard ? await input.guard(locked, tx) : true
    if (!guarded) return unchanged
    const patch = guarded === true ? input.patch : guarded
    if ('snoozedUntil' in patch && !('status' in patch) && locked.status !== 'snoozed') {
      throw snoozeEndedError()
    }
    const fresh = diffConversationPatch(locked, patch, now)
    const freshFolders = diffFolderPatch(locked, patch, now)
    const rowUpdates = { ...fresh.updates, ...freshFolders.updates }
    const { added, removed } = await changeTags(tx, conversationId, tags, input.tags ?? {})
    const tagsChanged = added.length + removed.length > 0
    if (Object.keys(rowUpdates).length === 0 && !tagsChanged) return unchanged

    const slaColumns = await slaColumnsForUpdate(tx, locked, rowUpdates, freshFolders.changes, tagsChanged, now)

    const slaPause = rowUpdates.status === 'pending' && locked.status !== 'pending' ? { slaPausedAt: now } : {}
    const [row] = await tx
      .update(conversation)
      .set({
        ...rowUpdates,
        ...slaColumns,
        ...slaPause,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(eq(conversation.id, conversationId))
      .returning()

    // Same transaction as the update it describes, so the two can never
    // diverge.
    if (input.macro) {
      await recordMacroActivity(tx, {
        conversationId,
        macro: input.macro,
        changes: fresh.changes,
        addedTags: added.map((tag) => tag.name),
        actorUserId: actor.id,
      })
    } else {
      await recordConversationActivity(tx, conversationId, fresh.changes, actor.id)
      const tagLines = [
        ...added.map((tag) => `Added the tag ${tag.name}.`),
        ...removed.map((tag) => `Removed the tag ${tag.name}.`),
      ]
      if (tagLines.length) {
        await tx.insert(conversationMessage).values(
          tagLines.map((body) => ({
            id: randomUUID(),
            conversationId,
            kind: 'activity',
            body,
            senderKind: 'system',
            senderUserId: actor.id,
            isPrivate: true,
            createdAt: new Date(),
          }))
        )
      }
    }
    await recordFolderActivity(tx, conversationId, freshFolders.changes, actor.id)

    const statusChange = fresh.changes.find((change) => change.field === 'status')
    if (statusChange) {
      await recordConversationStatusEvent(tx, {
        projectId: existing.projectId,
        inboxId: existing.inboxId,
        conversationId,
        fromStatus: statusChange.from,
        toStatus: statusChange.to as string,
        actorUserId: actor.id,
        occurredAt: now,
      })
    }

    return {
      row,
      previous: locked,
      changes: fresh.changes,
      changed: true,
      addedTagIds: added.map((tag) => tag.id),
    }
  })
  const previous = { status: result.previous.status, snoozedUntil: result.previous.snoozedUntil }
  if (!result.changed) {
    return { conversation: result.row, changed: false, previous, addedTagIds: [], assignedTo: null }
  }
  const updated = result.row
  const changes = result.changes

  await announceConversationUpdated(existing, actor.id)

  const assigneeChange = changes.find((change) => change.field === 'assigneeUserId')
  const assignedTo = assigneeChange?.to && assigneeChange.to !== actor.id ? assigneeChange.to : null
  if (assignedTo && input.notifyAssignee !== false) notifyConversationAssigned(existing, assignedTo, actor)

  return { conversation: updated, changed: true, previous, addedTagIds: result.addedTagIds, assignedTo }
}
