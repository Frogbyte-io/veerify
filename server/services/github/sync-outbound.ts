import { and, eq, inArray, or } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { account, user } from '~/server/database/schema/auth'
import {
  githubInstallation,
  taskGithubComment,
  taskGithubIssue,
  type TaskGithubIssueRow,
} from '~/server/database/schema/github'
import { task, taskAssignee, taskComment, type TaskRow } from '~/server/database/schema/tasks'
import { parseMentions } from '~/lib/task-mentions'
import { TASK_PRIORITIES, TASK_TYPES } from '~/lib/tasks'
import { installationAuth, writeAuthFor, type WriteAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import { GithubApiError } from './http'
import {
  addAssignees,
  addLabels,
  createComment,
  createIssue,
  createLabel,
  deleteComment,
  getComment,
  getIssue,
  labelExists,
  listComments,
  listIssuesSince,
  patchIssue,
  removeAssignees,
  removeLabel,
  updateComment,
  type CallContext,
  type GithubCommentPayload,
} from './issues-api'
import { lockGithubIssues } from './issue-lock'
import {
  issueAssignees,
  issueToFields,
  labelNames,
  labelsFor,
  normalizeGithubText,
  prefixed,
  priorityFromLabels,
  sortedIds,
  stripViaVeerifyPrefix,
  toGithubMarkdown,
  typeFromLabels,
  viaVeerifyPrefix,
  type GithubIssuePayload,
  type IssueFields,
} from './mapping'
import { mergeComment } from './merge'
import { enqueueSyncOp, type SyncOpRow } from './outbox'
import { githubIdsOfUsers, githubLoginsOfUsers, projectUsersByGithubId } from './people'
import { lockWorkspaceRepositories } from './repo-lock'
import { applyAsInstallation } from './sync-apply'
import { applyCommentEvent, applyIssueRead, issueStateOf, type Tx } from './sync-inbound'
import { githubStateOfTasks, type TaskGithubDto } from './task-state'

/**
 * Veerify → GitHub (Stage 07B, `docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md`, "Outbound"). The worker
 * (`sync-worker.ts`) runs these for claimed ops. Every push reads the issue first and applies it through the inbound
 * merge (so GitHub's changes reach the task and conflicts are recorded, never pushed), then writes only what is left
 * on the Veerify side, field by field (labels and assignees with their add / remove endpoints, never a full replace),
 * and finally moves the snapshot of the pushed fields to GitHub's answer under the repository and issue locks.
 */

/** What a handler tells the worker. Errors from GitHub are thrown (`GithubApiError`) and classified there. */
export type OpOutcome =
  | { kind: 'done' }
  | { kind: 'defer'; at: Date; reason: string }
  /** Refused by GitHub or by Veerify's own check (422, a title too long): shown on the task, not retried. */
  | { kind: 'refused'; message: string }

export const DONE: OpOutcome = { kind: 'done' }
/** How long ops of a paused link wait before they look again (nothing is lost: they run once it syncs). */
export const PAUSED_RETRY_MS = 15 * 60_000
export const GITHUB_TITLE_MAX = 256

export function deferFor(ms: number, reason: string): OpOutcome {
  return { kind: 'defer', at: new Date(Date.now() + ms), reason }
}

export interface SyncLink {
  link: TaskGithubIssueRow
  task: TaskRow
  organizationId: string
  state: TaskGithubDto | null
}

/** The task's issue link with its task and sync state (paused, broken, pending), read without locks. */
export async function loadSyncLink(taskId: string | null): Promise<SyncLink | null> {
  if (!taskId) return null
  const [row] = await db
    .select({ link: taskGithubIssue, task, organizationId: githubInstallation.organizationId })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .leftJoin(githubInstallation, eq(githubInstallation.id, taskGithubIssue.installationRowId))
    .where(eq(taskGithubIssue.taskId, taskId))
  if (!row || !row.task.projectId || !row.organizationId) return null
  const states = await githubStateOfTasks([
    { id: row.task.id, projectId: row.task.projectId, conflict: row.task.conflict ?? null },
  ])
  return { link: row.link, task: row.task, organizationId: row.organizationId, state: states.get(taskId) ?? null }
}

export function readContext(config: GithubAppConfig, link: TaskGithubIssueRow): Promise<CallContext> {
  return installationAuth(config, link.installationRowId!, link.repoId).then((auth) => ({
    config,
    auth: auth.auth,
    quotaKey: link.installationRowId!,
  }))
}

/** Whether a failure with a person's token should be tried once more with the installation token. */
function retryAsInstallation(error: unknown): boolean {
  return (
    error instanceof GithubApiError &&
    !error.rateLimited &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  )
}

/**
 * Runs `write` with the acting person's token when Veerify has one, else (and after a 401 / 403 / 404 with it, once)
 * with the installation token. Veerify's project access is the authority: the person's token only makes GitHub show
 * who did it.
 */
export async function withWriteAuth<T>(
  config: GithubAppConfig,
  link: TaskGithubIssueRow,
  actorUserId: string | null,
  write: (ctx: CallContext, as: WriteAuth['as']) => Promise<T>
): Promise<T> {
  const first = await writeAuthFor(config, actorUserId, link.installationRowId!, link.repoId)
  const ctx = (auth: WriteAuth): CallContext => ({ config, auth: auth.auth, quotaKey: link.installationRowId! })
  try {
    return await write(ctx(first), first.as)
  } catch (error) {
    if (first.as !== 'user' || !retryAsInstallation(error)) throw error
    const fallback = await installationAuth(config, link.installationRowId!, link.repoId)
    return write(ctx(fallback), fallback.as)
  }
}

function repositoryOf(link: TaskGithubIssueRow) {
  return { id: link.repoId, full_name: link.repoFullName }
}

/** A minimal issue payload for applying comment reads (the inbound handler checks the address and the link). */
function issueStub(link: TaskGithubIssueRow): GithubIssuePayload {
  return {
    id: link.issueId!,
    node_id: link.issueNodeId!,
    number: link.issueNumber!,
    title: link.snapTitle,
    state: link.snapOpen ? 'open' : 'closed',
    updated_at: (link.remoteUpdatedAt ?? new Date()).toISOString(),
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Labels

const LABEL_COLORS: Record<string, string> = {
  'type:bug': 'd73a4a',
  'type:story': '0e8a16',
  'type:task': '1d76db',
  'priority:urgent': 'b60205',
  'priority:high': 'd93f0b',
  'priority:medium': 'fbca04',
  'priority:low': 'c2e0c6',
}
const knownLabels = new Map<string, number>()
const LABEL_CACHE_MS = 60 * 60_000

/** Creates Veerify's label in the repository when it is missing (installation token; cached an hour). */
async function ensureLabel(config: GithubAppConfig, link: TaskGithubIssueRow, name: string) {
  const key = `${link.repoId}:${name.toLowerCase()}`
  const seen = knownLabels.get(key)
  if (seen && seen > Date.now()) return
  const ctx = await readContext(config, link)
  if (!(await labelExists(ctx, link.repoFullName, name))) {
    await createLabel(ctx, link.repoFullName, name, LABEL_COLORS[name] ?? 'ededed')
  }
  knownLabels.set(key, Date.now() + LABEL_CACHE_MS)
}

/** Test seam. */
export function clearLabelCache() {
  knownLabels.clear()
}

/**
 * The label changes that make the issue's `type:*` or `priority:*` labels say `value`: Veerify's other labels of
 * that prefix go, the one for `value` is added unless the issue has it in any spelling. `none` has no label.
 */
export function labelChanges(labels: string[], prefix: 'type' | 'priority', value: string) {
  const known: readonly string[] = prefix === 'type' ? TASK_TYPES : TASK_PRIORITIES.filter((item) => item !== 'none')
  const remove = labels.filter((label) => {
    const current = prefixed(label, prefix)
    return current !== null && known.includes(current) && current !== value
  })
  const has = labels.some((label) => prefixed(label, prefix) === value)
  const add = value === 'none' || has ? [] : [`${prefix}:${value}`]
  return { add, remove }
}

// ---------------------------------------------------------------------------------------------------------------
// Issue fields

/** GitHub logins of GitHub user ids that belong to Veerify users (for the assignee endpoints). */
async function loginsOfGithubIds(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map()
  const rows = await db
    .select({ githubId: account.accountId, login: user.githubLogin })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(
      and(
        eq(account.providerId, 'github'),
        inArray(
          account.accountId,
          ids.map((id) => String(id))
        )
      )
    )
  return new Map(rows.filter((row) => row.login).map((row) => [Number(row.githubId), row.login!]))
}

/** The task's synced fields in GitHub form, read now. */
export async function localIssueFields(row: TaskRow): Promise<IssueFields> {
  const executor = db as unknown as Tx
  const assignees = await db
    .select({ userId: taskAssignee.userId })
    .from(taskAssignee)
    .where(eq(taskAssignee.taskId, row.id))
  const githubIdOf = await githubIdsOfUsers(
    executor,
    assignees.map((item) => item.userId)
  )
  const loginOf = await githubLoginsOfUsers(
    executor,
    parseMentions(row.description).map((mention) => mention.id)
  )
  return {
    title: row.title,
    description: toGithubMarkdown(row.description, (id) => loginOf.get(id) ?? null),
    open: row.status !== 'done',
    type: row.type as IssueFields['type'],
    priority: row.priority as IssueFields['priority'],
    assignees: sortedIds(githubIdOf.values()),
  }
}

/**
 * Moves the snapshot of the pushed fields to what GitHub answered, under the repository and issue locks, and clears
 * the sync error. A delivery applied meanwhile with a newer `updated_at` keeps its issue state (it already shows these
 * writes or later ones).
 */
async function writeBack(
  sync: SyncLink,
  answer: GithubIssuePayload,
  pushed: (keyof IssueFields)[],
  error: string | null
) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    if (!current || current.state !== 'linked' || current.issueNodeId !== link.issueNodeId) return
    const fields = issueToFields(answer)
    const labels = labelNames(answer)
    const set: Partial<typeof taskGithubIssue.$inferInsert> = {
      syncError: error,
      syncErrorAt: error ? new Date() : null,
      syncedAt: new Date(),
      updatedAt: new Date(),
    }
    if (pushed.includes('title')) set.snapTitle = fields.title
    if (pushed.includes('description')) set.snapBody = fields.description
    if (pushed.includes('open')) {
      set.snapOpen = fields.open
      set.snapStateReason = answer.state_reason ?? null
    }
    if (pushed.includes('type')) set.snapTypeLabel = typeFromLabels(labels)
    if (pushed.includes('priority')) set.snapPriorityLabel = priorityFromLabels(labels)
    if (pushed.includes('assignees')) set.snapAssigneeIds = fields.assignees
    const answeredAt = new Date(answer.updated_at)
    if (!current.remoteUpdatedAt || answeredAt.getTime() >= current.remoteUpdatedAt.getTime()) {
      set.remoteUpdatedAt = answeredAt
      set.remoteState = issueStateOf(answer)
      set.githubAssignees = issueAssignees(answer).map((item) => ({
        id: item.id,
        login: item.login,
        avatarUrl: item.avatar_url ?? null,
      }))
    }
    await tx.update(taskGithubIssue).set(set).where(eq(taskGithubIssue.id, link.id))
  })
}

/** Records a sync error on the link (a refused push, or a failure the worker retries). */
export async function setSyncError(taskId: string | null, message: string | null) {
  if (!taskId) return
  await db
    .update(taskGithubIssue)
    .set({ syncError: message, syncErrorAt: message ? new Date() : null })
    .where(eq(taskGithubIssue.taskId, taskId))
}

/** Statuses after which the issue may be gone or moved: the reconcile check (`issue_read`) decides, not a retry. */
function issueGone(error: unknown): boolean {
  return error instanceof GithubApiError && (error.status === 404 || error.status === 410 || error.status === 301)
}

/**
 * `issue_push` and `issue_close`: read the issue, apply GitHub's side, push what is left of Veerify's. A deleted task
 * only closes its issue (as not planned); the link stays.
 */
export async function pushIssue(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state === 'broken') return DONE
  if (sync.link.state === 'pending_create') {
    // The create sends everything once the issue exists.
    await enqueueSyncOp(db, { kind: 'issue_create', taskId: sync.task.id, actorUserId: op.actorUserId })
    return DONE
  }
  if (sync.state?.syncState === 'paused') return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  const read = await readContext(config, link)
  let issue: GithubIssuePayload
  try {
    issue = await getIssue(read, link.repoFullName, link.issueNumber!)
  } catch (error) {
    if (!issueGone(error)) throw error
    // Deleted, moved or no longer reachable: the read decides (and re-resolves a renamed repository).
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
    return DONE
  }

  if (sync.task.deletedAt) {
    if (issue.state === 'closed') return DONE
    const answer = await withWriteAuth(config, link, op.actorUserId, (ctx) =>
      patchIssue(ctx, link.repoFullName, link.issueNumber!, { state: 'closed', state_reason: 'not_planned' })
    )
    await writeBack(sync, answer, ['open'], null)
    return DONE
  }

  const applied = await applyAsInstallation(
    link.installationRowId!,
    { issue, repository: repositoryOf(link) },
    (tx, ctx) => {
      ctx.noPushQueue = true
      return applyIssueRead(tx, ctx)
    }
  )
  // The installation went away, the link paused or broke, or a newer delivery was applied meanwhile: look again.
  if (!applied?.result) return deferFor(5_000, 'Waiting for GitHub')
  const merged = applied.result
  const push = Object.fromEntries(
    Object.entries(merged.push).filter(([field, value]) => value !== undefined && !(field in merged.conflicts))
  ) as Partial<IssueFields>
  if (!Object.keys(push).length) {
    if (link.syncError) await setSyncError(sync.task.id, null)
    return DONE
  }
  return writeIssueFields(config, op, sync, issue, push)
}

async function writeIssueFields(
  config: GithubAppConfig,
  op: SyncOpRow,
  sync: SyncLink,
  issue: GithubIssuePayload,
  push: Partial<IssueFields>
): Promise<OpOutcome> {
  const { link } = sync
  let refused: string | null = null
  const pushed: (keyof IssueFields)[] = []
  const patch: Parameters<typeof patchIssue>[3] = {}
  if (push.title !== undefined) {
    if (push.title.length > GITHUB_TITLE_MAX) {
      refused = `The title is longer than GitHub allows (${GITHUB_TITLE_MAX} characters), so it was not sent.`
    } else {
      patch.title = push.title
      pushed.push('title')
    }
  }
  if (push.description !== undefined) {
    patch.body = push.description
    pushed.push('description')
  }
  if (push.open !== undefined) {
    patch.state = push.open ? 'open' : 'closed'
    if (!push.open) patch.state_reason = 'completed'
    pushed.push('open')
  }

  let labels = labelNames(issue)
  const labelOps = { add: [] as string[], remove: [] as string[] }
  for (const prefix of ['type', 'priority'] as const) {
    const value = push[prefix]
    if (!value) continue
    const changes = labelChanges(labels, prefix, value)
    labelOps.add.push(...changes.add)
    labelOps.remove.push(...changes.remove)
    pushed.push(prefix)
  }
  for (const name of labelOps.add) await ensureLabel(config, link, name)

  let addLogins: string[] = []
  let removeLogins: string[] = []
  if (push.assignees) {
    const wanted = new Set(push.assignees)
    const onIssue = issueAssignees(issue)
    const mappable = await projectUsersByGithubId(
      db as unknown as Tx,
      sync.task.projectId!,
      onIssue.map((item) => item.id)
    )
    const remoteIds = new Set(onIssue.map((item) => item.id))
    const logins = await loginsOfGithubIds([...wanted].filter((id) => !remoteIds.has(id)))
    addLogins = [...logins.values()]
    // Only people who are Veerify users of the project are ever removed: GitHub-only assignees stay.
    removeLogins = onIssue.filter((item) => mappable.has(item.id) && !wanted.has(item.id)).map((item) => item.login)
    pushed.push('assignees')
  }

  const answer = await withWriteAuth(config, link, op.actorUserId, async (ctx) => {
    let latest = issue
    for (const name of labelOps.remove) {
      try {
        await removeLabel(ctx, link.repoFullName, link.issueNumber!, name)
      } catch (error) {
        // Removed meanwhile.
        if (!(error instanceof GithubApiError && error.status === 404)) throw error
      }
    }
    if (labelOps.add.length) await addLabels(ctx, link.repoFullName, link.issueNumber!, labelOps.add)
    if (labelOps.add.length || labelOps.remove.length) {
      const removed = new Set(labelOps.remove)
      labels = [...labels.filter((name) => !removed.has(name)), ...labelOps.add]
      latest = { ...latest, labels: labels.map((name) => ({ name })) }
    }
    if (addLogins.length) latest = await addAssignees(ctx, link.repoFullName, link.issueNumber!, addLogins)
    if (removeLogins.length) latest = await removeAssignees(ctx, link.repoFullName, link.issueNumber!, removeLogins)
    if (Object.keys(patch).length) latest = await patchIssue(ctx, link.repoFullName, link.issueNumber!, patch)
    return latest
  })
  await writeBack(sync, answer, pushed, refused)
  return refused ? { kind: 'refused', message: refused } : DONE
}

// ---------------------------------------------------------------------------------------------------------------
// Issue create

function ambiguous(op: SyncOpRow): boolean {
  return op.lastStatus !== null && (op.lastStatus === 0 || op.lastStatus >= 500)
}

/**
 * Looks for an issue an earlier attempt may have created although no answer came back (a timeout, a 5xx): an issue of
 * the repository with the posted title, created since the link was written. The inbound read adopts it.
 */
async function adoptEarlierCreate(config: GithubAppConfig, sync: SyncLink): Promise<boolean> {
  const { link } = sync
  const read = await readContext(config, link)
  const since = new Date(link.updatedAt.getTime() - 5 * 60_000)
  const candidates = (await listIssuesSince(read, link.repoFullName, since, { maxPages: 2 })).filter(
    (item) => item.title === link.snapTitle && !item.pull_request
  )
  for (const candidate of candidates.reverse()) {
    const applied = await applyAsInstallation(
      link.installationRowId!,
      { issue: candidate, repository: repositoryOf(link) },
      (tx, ctx) => applyIssueRead(tx, ctx)
    )
    const [after] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id))
    if (applied && after?.state === 'linked') return true
  }
  return false
}

/** `issue_create`: posts the task as a new issue of the link's repository and links it (pending → linked). */
export async function createIssueForOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state !== 'pending_create') return DONE
  if (sync.state?.pausedReason) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  if (ambiguous(op) && (await adoptEarlierCreate(config, sync))) {
    await enqueueSyncOp(db, { kind: 'issue_push', taskId: sync.task.id, actorUserId: op.actorUserId })
    return DONE
  }
  if (sync.task.deletedAt) {
    // Deleted before its issue existed: nothing to create.
    await db
      .delete(taskGithubIssue)
      .where(and(eq(taskGithubIssue.id, link.id), eq(taskGithubIssue.state, 'pending_create')))
    return DONE
  }
  const local = await localIssueFields(sync.task)
  if (local.title.length > GITHUB_TITLE_MAX) {
    return {
      kind: 'refused',
      message: `The title is longer than GitHub allows (${GITHUB_TITLE_MAX} characters), so the issue was not created.`,
    }
  }
  const labels = labelsFor(local.type!, local.priority!)
  for (const name of labels) await ensureLabel(config, link, name)
  const logins = await loginsOfGithubIds(local.assignees)
  // What is posted, written first: an `issues` delivery for it adopts the link by repository and title.
  await db
    .update(taskGithubIssue)
    .set({
      snapTitle: local.title,
      snapBody: local.description,
      snapOpen: true,
      snapTypeLabel: local.type,
      snapPriorityLabel: local.priority,
      snapAssigneeIds: local.assignees,
      updatedAt: new Date(),
    })
    .where(and(eq(taskGithubIssue.id, link.id), eq(taskGithubIssue.state, 'pending_create')))
  const answer = await withWriteAuth(config, link, op.actorUserId, (ctx) =>
    createIssue(ctx, link.repoFullName, {
      title: local.title,
      body: local.description,
      labels,
      assignees: [...logins.values()],
    })
  )
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: answer.number }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    if (!current || current.state !== 'pending_create') return
    const fields = issueToFields(answer)
    const answerLabels = labelNames(answer)
    await tx
      .update(taskGithubIssue)
      .set({
        state: 'linked',
        issueNumber: answer.number,
        issueId: answer.id,
        issueNodeId: answer.node_id,
        snapTitle: fields.title,
        snapBody: fields.description,
        snapOpen: fields.open,
        snapStateReason: answer.state_reason ?? null,
        snapAssigneeIds: fields.assignees,
        // Labels GitHub dropped (a person without push access) count as not agreed, so the push adds them.
        snapTypeLabel: typeFromLabels(answerLabels) ?? '',
        snapPriorityLabel: answerLabels.some((label) => prefixed(label, 'priority'))
          ? priorityFromLabels(answerLabels)
          : local.priority === 'none'
            ? 'none'
            : '',
        githubAssignees: issueAssignees(answer).map((item) => ({
          id: item.id,
          login: item.login,
          avatarUrl: item.avatar_url ?? null,
        })),
        remoteUpdatedAt: new Date(answer.updated_at),
        remoteState: issueStateOf(answer),
        syncedAt: new Date(),
        syncError: null,
        syncErrorAt: null,
        updatedAt: new Date(),
      })
      .where(eq(taskGithubIssue.id, link.id))
  })
  // Whatever differs now (a Done task, assignees or labels GitHub dropped, edits made meanwhile) is pushed next.
  await enqueueSyncOp(db, { kind: 'issue_push', taskId: sync.task.id, actorUserId: op.actorUserId })
  return DONE
}

// ---------------------------------------------------------------------------------------------------------------
// Comments

/** The GitHub-form text of a task comment: mentions as `@login`, and the via-Veerify line when posted for someone. */
async function commentText(body: string, via: string | null): Promise<string> {
  const loginOf = await githubLoginsOfUsers(
    db as unknown as Tx,
    parseMentions(body).map((mention) => mention.id)
  )
  const text = toGithubMarkdown(body, (id) => loginOf.get(id) ?? null)
  return via === null ? text : `${viaVeerifyPrefix(via)}${text}`
}

async function authorName(userId: string | null): Promise<string> {
  if (!userId) return 'Someone'
  const [row] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId))
  return row?.name ?? 'Someone'
}

/** Applies a read GitHub comment (created, edited or deleted) through the inbound handler. */
async function applyCommentRead(
  link: TaskGithubIssueRow,
  issue: GithubIssuePayload,
  action: 'created' | 'edited' | 'deleted',
  comment: GithubCommentPayload
) {
  await applyAsInstallation(
    link.installationRowId!,
    { action, issue, comment, repository: repositoryOf(link) },
    (tx, ctx) => {
      ctx.action = action
      return applyCommentEvent(tx, ctx)
    }
  )
}

/**
 * Links our comment row to the comment GitHub created, under the issue lock. When an echo adopted a twin (another
 * pending comment with the same text) with this id, the twin goes back to pending and gets its own answer later.
 */
async function linkPostedComment(sync: SyncLink, taskCommentId: string, answer: GithubCommentPayload) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [twin] = await tx
      .select({ taskCommentId: taskGithubComment.taskCommentId })
      .from(taskGithubComment)
      .where(eq(taskGithubComment.githubCommentId, answer.id))
      .for('update')
    if (twin && twin.taskCommentId !== taskCommentId) {
      await tx
        .update(taskGithubComment)
        .set({ githubCommentId: null, state: 'pending', updatedAt: new Date() })
        .where(eq(taskGithubComment.taskCommentId, twin.taskCommentId))
    }
    await tx
      .update(taskGithubComment)
      .set({
        githubCommentId: answer.id,
        state: 'linked',
        snapBody: answer.body ?? '',
        remoteUpdatedAt: new Date(answer.updated_at),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(taskGithubComment.taskCommentId, taskCommentId),
          or(eq(taskGithubComment.state, 'pending'), eq(taskGithubComment.githubCommentId, answer.id))
        )
      )
  })
}

/** A comment of ours whose POST got no answer: found among the issue's comments since it was written, by its text. */
async function findPostedComment(config: GithubAppConfig, link: TaskGithubIssueRow, text: string, since: Date) {
  const read = await readContext(config, link)
  const comments = await listComments(read, link.repoFullName, link.issueNumber!, new Date(since.getTime() - 60_000))
  const taken = new Set(
    (
      await db
        .select({ id: taskGithubComment.githubCommentId })
        .from(taskGithubComment)
        .where(eq(taskGithubComment.issueLinkId, link.id))
    ).map((row) => row.id)
  )
  return (
    comments.find(
      (item) => !taken.has(item.id) && normalizeGithubText(item.body ?? '') === normalizeGithubText(text)
    ) ?? null
  )
}

/**
 * `comment_push` and `comment_delete`: makes the issue show the task comment as it is now. A public, live comment is
 * created or edited (newest wins against an edit on GitHub); an internal or deleted one is deleted on GitHub. Internal
 * comments are never sent, whatever the op says.
 */
export async function syncComment(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  if (!op.taskCommentId) return DONE
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state === 'broken') return DONE
  if (sync.link.state === 'pending_create') return deferFor(60_000, 'The issue is being created')
  if (sync.state?.syncState === 'paused') return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  const [comment] = await db
    .select()
    .from(taskComment)
    .where(and(eq(taskComment.id, op.taskCommentId), eq(taskComment.taskId, link.taskId)))
  const [synced] = await db
    .select()
    .from(taskGithubComment)
    .where(eq(taskGithubComment.taskCommentId, op.taskCommentId))
  const wanted = Boolean(comment && !comment.deletedAt && !comment.internal && !sync.task.deletedAt)

  let row = synced && synced.issueLinkId === link.id ? synced : null
  if (row?.state === 'pending') {
    // An earlier attempt may have posted it without an answer: adopt it rather than post twice.
    const found = await findPostedComment(config, link, row.snapBody, row.updatedAt)
    if (found) {
      await linkPostedComment(sync, row.taskCommentId, found)
      row = { ...row, state: 'linked', githubCommentId: found.id, snapBody: found.body ?? '' }
    } else if (!wanted) {
      await db.delete(taskGithubComment).where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
      return DONE
    }
  }

  if (!wanted) {
    if (!row || row.state !== 'linked' || !row.githubCommentId) return DONE
    const githubCommentId = row.githubCommentId
    await withWriteAuth(config, link, op.actorUserId, async (ctx) => {
      try {
        await deleteComment(ctx, link.repoFullName, githubCommentId)
      } catch (error) {
        // Gone already.
        if (!(error instanceof GithubApiError && error.status === 404)) throw error
      }
    })
    await db
      .update(taskGithubComment)
      .set({ state: 'deleted', updatedAt: new Date() })
      .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
    return DONE
  }

  if (!row || row.state === 'deleted' || row.state === 'pending') {
    return postComment(config, sync, comment!, row?.state === 'pending' ? row.snapBody : null)
  }
  return editComment(config, sync, comment!, row)
}

async function postComment(
  config: GithubAppConfig,
  sync: SyncLink,
  comment: typeof taskComment.$inferSelect,
  pendingText: string | null
): Promise<OpOutcome> {
  const { link } = sync
  const name = await authorName(comment.authorUserId)
  const answer = await withWriteAuth(config, link, comment.authorUserId, async (ctx, as) => {
    const text = await commentText(comment.body, as === 'installation' ? name : null)
    // Written before the POST: the echo (`issue_comment.created` with this text) adopts it instead of a new comment.
    if (text !== pendingText) {
      await db
        .insert(taskGithubComment)
        .values({ taskCommentId: comment.id, issueLinkId: link.id, state: 'pending', snapBody: text })
        .onConflictDoUpdate({
          target: taskGithubComment.taskCommentId,
          set: { state: 'pending', githubCommentId: null, snapBody: text, updatedAt: new Date() },
        })
      pendingText = text
    }
    return createComment(ctx, link.repoFullName, link.issueNumber!, text)
  })
  await linkPostedComment(sync, comment.id, answer)
  return DONE
}

async function editComment(
  config: GithubAppConfig,
  sync: SyncLink,
  comment: typeof taskComment.$inferSelect,
  row: typeof taskGithubComment.$inferSelect
): Promise<OpOutcome> {
  const { link } = sync
  const via = stripViaVeerifyPrefix(row.snapBody)
  const local = await commentText(comment.body, via ? via.name : null)
  if (normalizeGithubText(local) === normalizeGithubText(row.snapBody)) return DONE
  const read = await readContext(config, link)
  let remote: GithubCommentPayload
  try {
    remote = await getComment(read, link.repoFullName, row.githubCommentId!)
  } catch (error) {
    if (!(error instanceof GithubApiError && error.status === 404)) throw error
    // Deleted on GitHub: a delete wins over an edit racing it.
    await applyCommentRead(link, issueStub(link), 'deleted', {
      id: row.githubCommentId!,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    return DONE
  }
  const merged = mergeComment(
    { body: local, updatedAt: comment.updatedAt },
    { body: remote.body ?? '', updatedAt: new Date(remote.updated_at) },
    row.snapBody
  )
  if (merged.action !== 'push') {
    await applyCommentRead(link, issueStub(link), 'edited', remote)
    return DONE
  }
  // Ours posted with the installation token is edited with it; a person's own comment with their token.
  const answer = await withWriteAuth(config, link, via ? null : comment.authorUserId, (ctx) =>
    updateComment(ctx, link.repoFullName, row.githubCommentId!, local)
  )
  await db
    .update(taskGithubComment)
    .set({ snapBody: answer.body ?? '', remoteUpdatedAt: new Date(answer.updated_at), updatedAt: new Date() })
    .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), eq(taskGithubComment.state, 'linked')))
  return DONE
}
