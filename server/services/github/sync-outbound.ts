import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { account, user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  taskGithubComment,
  taskGithubIssue,
  type TaskGithubIssueRow,
} from '~/server/database/schema/github'
import { task, taskAssignee, taskComment, type TaskRow } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { writesToGithub } from '~/lib/github-repo-settings'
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
  getRepository,
  labelExists,
  listComments,
  listIssuesCreatedSince,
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
import { assertLeaseIn, enqueueSyncOp, holdLease, type SyncOpRow } from './outbox'
import { githubIdsOfUsers, githubLoginsOfUsers, projectUsersByGithubId } from './people'
import { lockWorkspaceRepositories } from './repo-lock'
import {
  attemptListingSince,
  attemptMarkerOf,
  createdAfterAttempt,
  stripAttemptMarker,
  withAttemptMarker,
  writtenByAttempt,
} from './attempts'
import { announceAfter, feedbackInProgressForTask, type FeedbackChange } from './feedback-issue-sync'
import { confirmMissingLabels } from './labels'
import { applyAsInstallation } from './sync-apply'
import {
  applyCommentEvent,
  applyDeliveredVisibility,
  applyIssueRead,
  issueStateOf,
  lockRepositoryConnections,
  sameIssueState,
  publishProjectsAfter,
  refreshRepositoryName,
  type Tx,
} from './sync-inbound'
import { connectionSharesContent, deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'

/**
 * Veerify → GitHub (Stage 07B, `docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md`, "Outbound"). The worker
 * (`sync-worker.ts`) runs these for claimed ops. Every op first resolves the repository by id (its current name and
 * visibility, from GitHub itself), so a renamed repository whose old name now belongs to someone else never receives a
 * write, and a repository that turned private is seen before its content is read. A push then reads the issue and
 * applies it through the inbound merge (GitHub's changes reach the task, conflicts are recorded, never pushed), writes
 * only what is left on the Veerify side, field by field (labels and assignees with their add / remove endpoints, never
 * a full replace), and moves the snapshot of the pushed fields to GitHub's answer under the repository and issue locks.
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

export type PauseReason = 'tasks_off' | 'not_connected' | 'access_lost' | 'suspended' | 'not_shared'

export interface SyncLink {
  link: TaskGithubIssueRow
  task: TaskRow
  organizationId: string
  /** The link's connection syncs GitHub → Veerify only (07C): nothing is written to GitHub for it. */
  oneWay: boolean
  /** The connection's `direction_revision` (07C); comment ops queued at another one are never sent. */
  directionRevision: number | null
  /**
   * Why the link may not sync now, checked for this link's own installation and repository (pending creates too):
   * Tasks off, no connection of the repository through that installation in the task's project, access lost, the
   * installation suspended, or a private repository whose sharing no admin confirmed. `null` when it may.
   */
  paused: PauseReason | null
}

/** The task's issue link with its task and whether it may sync, read without locks (the worker re-checks under them). */
export async function loadSyncLink(taskId: string | null): Promise<SyncLink | null> {
  if (!taskId) return null
  const [row] = await db
    .select({
      link: taskGithubIssue,
      task,
      organizationId: project.organizationId,
      settings: project.settings,
      installationOrg: githubInstallation.organizationId,
      suspendedAt: githubInstallation.suspendedAt,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .leftJoin(githubInstallation, eq(githubInstallation.id, taskGithubIssue.installationRowId))
    .where(eq(taskGithubIssue.taskId, taskId))
  if (!row || !row.task.projectId) return null
  let paused: PauseReason | null = null
  let oneWay = false
  let directionRevision: number | null = null
  if (!isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')) paused = 'tasks_off'
  else if (!row.link.installationRowId || row.installationOrg !== row.organizationId) paused = 'not_connected'
  else if (row.suspendedAt) paused = 'suspended'
  else {
    const [connection] = await db
      .select()
      .from(githubRepoConnection)
      .where(
        and(
          eq(githubRepoConnection.projectId, row.task.projectId),
          eq(githubRepoConnection.repoId, row.link.repoId),
          eq(githubRepoConnection.installationRowId, row.link.installationRowId)
        )
      )
    oneWay = Boolean(connection && !writesToGithub(connection))
    directionRevision = connection?.directionRevision ?? null
    if (!connection) paused = 'not_connected'
    else if (connection.accessLostAt) paused = 'access_lost'
    else if (!connectionSharesContent(connection)) paused = 'not_shared'
  }
  return { link: row.link, task: row.task, organizationId: row.organizationId, paused, oneWay, directionRevision }
}

export function readContext(config: GithubAppConfig, link: TaskGithubIssueRow): Promise<CallContext> {
  return installationAuth(config, link.installationRowId!, link.repoId).then((auth) => ({
    config,
    auth: auth.auth,
    quotaKey: link.installationRowId!,
  }))
}

/** A repository as the worker passes it to the inbound handler: GitHub's current name and visibility. */
export interface VerifiedRepository {
  id: number
  full_name: string
  /** Unknown counts as private (fail closed). */
  visibility: RepoVisibility
}

/**
 * The link's repository resolved by id with the installation token (ETag-cached, so mostly a free 304): its current
 * name and visibility, from GitHub itself. A new name is applied to the installation's connections and links (for
 * display; every call addresses the repository by id). A visibility other than public is applied right away, as a
 * delivery saying so would be (it only ever tightens), and the op then waits unless this link's connection has the
 * admin's sharing confirmation: nothing is written to, or read from, a repository that turned private without it.
 * Reads call this again after fetching content, so content fetched after a change to private is never applied. A
 * repository the installation cannot reach defers the op (its webhooks mark access lost).
 */
export async function verifyRepository(
  config: GithubAppConfig,
  sync: SyncLink
): Promise<{ repository: VerifiedRepository } | { outcome: OpOutcome }> {
  const { link } = sync
  const read = await readContext(config, link)
  let found: Awaited<ReturnType<typeof getRepository>>
  try {
    found = await getRepository(read, link.repoId)
  } catch (error) {
    if (error instanceof GithubApiError && !error.rateLimited && (error.status === 404 || error.status === 403)) {
      return { outcome: deferFor(PAUSED_RETRY_MS, 'GitHub cannot reach the repository') }
    }
    throw error
  }
  if (!found || found.id !== link.repoId || !found.full_name) {
    return { outcome: deferFor(PAUSED_RETRY_MS, 'GitHub cannot reach the repository') }
  }
  const visibility: RepoVisibility = visibilityOf(found) ?? 'private'
  if (found.full_name !== link.repoFullName || visibility !== 'public') {
    const shared = await applyAsInstallation(
      link.installationRowId!,
      { repository: { id: link.repoId, full_name: found.full_name } },
      async (tx, ctx) => {
        const connections = await lockRepositoryConnections(tx, ctx.installation, [link.repoId])
        publishProjectsAfter(
          ctx,
          await refreshRepositoryName(tx, ctx.installation.id, { id: link.repoId, fullName: found.full_name })
        )
        if (visibility !== 'public') {
          publishProjectsAfter(ctx, await applyDeliveredVisibility(tx, connections, visibility))
        }
        const [own] = await tx
          .select()
          .from(githubRepoConnection)
          .where(
            and(
              eq(githubRepoConnection.projectId, sync.task.projectId!),
              eq(githubRepoConnection.repoId, link.repoId),
              eq(githubRepoConnection.installationRowId, link.installationRowId!)
            )
          )
        return Boolean(own && !own.accessLostAt && deliverySharesContent(own, visibility))
      }
    )
    if (!shared?.result) return { outcome: deferFor(PAUSED_RETRY_MS, 'Not syncing') }
  }
  return { repository: { id: found.id, full_name: found.full_name, visibility } }
}

/**
 * Thrown right before a write to GitHub when the link's repository was switched to GitHub → Veerify only (07C) after the
 * op started: the write is not sent and the op ends (`sync-worker.ts`).
 */
export class OneWayError extends Error {
  constructor() {
    super('The repository syncs GitHub → Veerify only')
    this.name = 'OneWayError'
  }
}

/**
 * Thrown right before a write when the link's connection is gone: the op waits like a paused link's. `sentFields`
 * are the push marker's fields this op already wrote to GitHub before it stopped: their markers stay, so the echo
 * of those writes is still recognised as ours.
 */
export class PausedError extends Error {
  readonly sentFields: string[]
  constructor(sentFields: string[] = []) {
    super('The repository is no longer connected')
    this.name = 'PausedError'
    this.sentFields = sentFields
  }
}

export const ONE_WAY_CREATE_MESSAGE =
  'Not created: this repository syncs GitHub → Veerify only. Switch it back to two-way to create the issue.'

/**
 * The write boundary's check (with the lease): the link's connection still syncs both ways. Read right before every
 * single write, so a direction saved while the op was reading GitHub stops it before its next write.
 */
async function assertTwoWay(link: TaskGithubIssueRow, op: SyncOpRow): Promise<void> {
  if (!link.installationRowId) return
  const [row] = await db
    .select({
      syncDirection: githubRepoConnection.syncDirection,
      directionRevision: githubRepoConnection.directionRevision,
    })
    .from(task)
    .innerJoin(
      githubRepoConnection,
      and(
        eq(githubRepoConnection.projectId, task.projectId),
        eq(githubRepoConnection.repoId, link.repoId),
        eq(githubRepoConnection.installationRowId, link.installationRowId)
      )
    )
    .where(eq(task.id, link.taskId))
  // Disconnected meanwhile: nothing is written; the op waits like any paused link's (never dropped).
  if (!row) throw new PausedError()
  if (!writesToGithub(row)) throw new OneWayError()
  // A comment op queued before the direction last changed (around a switch to one-way): never sent.
  // Revisions only grow on a connection; a reconnected repository's new row starts again at 0 and is not a switch.
  if (op.directionRevision !== null && op.directionRevision < row.directionRevision) throw new OneWayError()
}

/** Renews the op's lease and checks the direction: what runs right before every write to GitHub. */
function beforeWriteOf(op: SyncOpRow, link: TaskGithubIssueRow) {
  return async () => {
    await holdLease(op)
    await assertTwoWay(link, op)
  }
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
 * who did it. The op's lease is renewed right before each try, so a worker whose lease ran out never writes. Responses
 * to a person's token are not counted against the installation's quota.
 */
export async function withWriteAuth<T>(
  config: GithubAppConfig,
  op: SyncOpRow,
  link: TaskGithubIssueRow,
  actorUserId: string | null,
  write: (ctx: CallContext, as: WriteAuth['as']) => Promise<T>
): Promise<T> {
  const first = await writeAuthFor(config, actorUserId, link.installationRowId!, link.repoId)
  // Every single write renews (and checks) the op's lease first (`CallContext.beforeWrite`).
  const ctx = (auth: WriteAuth): CallContext => ({
    config,
    auth: auth.auth,
    quotaKey: auth.as === 'installation' ? link.installationRowId! : undefined,
    beforeWrite: beforeWriteOf(op, link),
  })
  try {
    return await write(ctx(first), first.as)
  } catch (error) {
    if (first.as !== 'user' || !retryAsInstallation(error)) throw error
    const fallback = await installationAuth(config, link.installationRowId!, link.repoId)
    return write(ctx(fallback), fallback.as)
  }
}

/**
 * Who a write appears as on GitHub (see `writtenByAttempt`): the person's GitHub user id (`id:<n>`, which survives a
 * rename of their account), their login when the id is not known, or the App's bot login.
 */
async function writerOf(config: GithubAppConfig, as: WriteAuth['as'], userId: string | null): Promise<string> {
  if (as === 'user' && userId) {
    const [row] = await db
      .select({ githubId: user.githubId, login: user.githubLogin })
      .from(user)
      .where(eq(user.id, userId))
    if (row?.githubId) return `id:${row.githubId}`
    if (row?.login) return row.login
  }
  return `${config.slug}[bot]`
}

/** A 404 confirms something is gone only when the installation token says so (a person's may just not see it). */
function goneForInstallation(error: unknown, as: WriteAuth['as']): boolean {
  return as === 'installation' && error instanceof GithubApiError && error.status === 404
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
async function ensureLabel(config: GithubAppConfig, op: SyncOpRow, link: TaskGithubIssueRow, name: string) {
  const key = `${link.repoId}:${name.toLowerCase()}`
  const seen = knownLabels.get(key)
  if (seen && seen > Date.now()) return
  const ctx = { ...(await readContext(config, link)), beforeWrite: beforeWriteOf(op, link) }
  if (!(await labelExists(ctx, link.repoId, name))) {
    await createLabel(ctx, link.repoId, name, LABEL_COLORS[name] ?? 'ededed')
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
 * Moves the snapshot of the pushed fields to what GitHub answered, under the repository and issue locks (and the op's
 * lease), and sets or clears the sync error. Only while the link is at the address written to and still holds the
 * issue state the push was based on (`read`: same `updated_at` and content), so nothing applied meanwhile is
 * overwritten; otherwise the push runs again. When GitHub's answer shows other fields changed than the ones written
 * (someone edited them meanwhile), the answer is not recorded as applied and the issue is read again, so those changes
 * reach the task.
 */
async function writeBack(
  op: SyncOpRow,
  sync: SyncLink,
  read: GithubIssuePayload,
  answer: GithubIssuePayload,
  pushed: (keyof IssueFields)[],
  error: string | null,
  expectedAssignees?: number[]
) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    await assertLeaseIn(tx, op)
    if (
      !current ||
      current.state !== 'linked' ||
      current.issueNodeId !== link.issueNodeId ||
      current.repoId !== link.repoId ||
      current.issueNumber !== link.issueNumber
    ) {
      return
    }
    const set: Partial<typeof taskGithubIssue.$inferInsert> = {
      syncError: error,
      syncErrorAt: error ? new Date() : null,
      pushInFlight: null,
      syncedAt: new Date(),
      updatedAt: new Date(),
    }
    const basedOn =
      current.remoteUpdatedAt?.getTime() === Date.parse(read.updated_at) &&
      (current.remoteState === null || sameIssueState(current.remoteState, issueStateOf(read)))
    if (!basedOn) {
      if (pushed.length) await enqueueSyncOp(tx, { kind: 'issue_push', taskId: link.taskId })
    } else {
      const fields = issueToFields(answer)
      const labels = labelNames(answer)
      if (pushed.includes('title')) set.snapTitle = fields.title
      if (pushed.includes('description')) set.snapBody = fields.description
      if (pushed.includes('open')) {
        set.snapOpen = fields.open
        set.snapStateReason = answer.state_reason ?? null
      }
      if (pushed.includes('type')) set.snapTypeLabel = typeFromLabels(labels) ?? ''
      if (pushed.includes('priority')) set.snapPriorityLabel = priorityFromLabels(labels) ?? ''
      if (pushed.includes('assignees')) set.snapAssigneeIds = expectedAssignees ?? fields.assignees
      if (onlyPushedChanged(read, answer, pushed, expectedAssignees)) {
        set.remoteUpdatedAt = new Date(answer.updated_at)
        set.remoteState = issueStateOf(answer)
        set.githubAssignees = issueAssignees(answer).map((item) => ({
          id: item.id,
          login: item.login,
          avatarUrl: item.avatar_url ?? null,
        }))
      } else {
        await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
      }
    }
    await tx.update(taskGithubIssue).set(set).where(eq(taskGithubIssue.id, link.id))
  })
}

/** Whether GitHub's answer differs from the issue read only in the fields Veerify wrote. */
function onlyPushedChanged(
  read: GithubIssuePayload,
  answer: GithubIssuePayload,
  pushed: (keyof IssueFields)[],
  expectedAssignees?: number[]
) {
  const before = issueToFields(read)
  const after = issueToFields(answer)
  const same = (field: keyof IssueFields) => {
    if (field === 'assignees' && expectedAssignees) {
      return JSON.stringify(sortedIds(expectedAssignees)) === JSON.stringify(after.assignees)
    }
    return pushed.includes(field) || JSON.stringify(before[field]) === JSON.stringify(after[field])
  }
  const otherLabels = (issue: GithubIssuePayload) =>
    labelNames(issue)
      .filter((label) => prefixed(label, 'type') === null && prefixed(label, 'priority') === null)
      .sort()
      .join('\n')
  return (
    (['title', 'description', 'open', 'type', 'priority', 'assignees'] as const).every(same) &&
    otherLabels(read) === otherLabels(answer)
  )
}

/** Records a sync error on the link (a refused push, or a failure the worker retries). */
export async function setSyncError(
  taskId: string | null,
  message: string | null,
  source: 'issue' | 'comment' = 'issue'
) {
  if (!taskId) return
  // Issue pushes and comment syncs keep their own error: each success clears only its own.
  const set =
    source === 'issue'
      ? { syncError: message, syncErrorAt: message ? new Date() : null }
      : { commentSyncError: message, commentSyncErrorAt: message ? new Date() : null }
  await db.update(taskGithubIssue).set(set).where(eq(taskGithubIssue.taskId, taskId))
}

/** Statuses after which the issue may be gone or moved: the read (`issue_read`) decides, not a retry. */
function issueGone(error: unknown): boolean {
  return error instanceof GithubApiError && (error.status === 404 || error.status === 410 || error.status === 301)
}

/**
 * `issue_push` and `issue_close`: read the issue, apply GitHub's side, push what is left of Veerify's. A deleted task
 * only closes its issue (as not planned); the link stays. An issue that cannot be read where the link has it is
 * checked by an `issue_read` while this op waits: it runs again once the address is repaired, and ends when the link
 * broke.
 */
export async function pushIssue(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state === 'broken') return DONE
  if (sync.link.state === 'pending_create') {
    // The create sends everything once the issue exists.
    await enqueueSyncOp(db, { kind: 'issue_create', taskId: sync.task.id, actorUserId: op.actorUserId })
    return DONE
  }
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  // GitHub → Veerify only (07C): nothing is written; switching back to two-way reads the issue and pushes then. The
  // worker ends the op and undoes what it marked (`settleStoppedOp`).
  if (sync.oneWay) throw new OneWayError()
  const { link } = sync
  const verified = await verifyRepository(config, sync)
  if ('outcome' in verified) return verified.outcome
  const read = await readContext(config, link)
  let issue: GithubIssuePayload
  try {
    issue = await getIssue(read, link.repoId, link.issueNumber!)
  } catch (error) {
    if (!issueGone(error)) throw error
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
    return deferFor(60_000, 'Checking the issue on GitHub')
  }
  if (issue.node_id !== link.issueNodeId) {
    // Another issue at this address: the read decides what happened to ours.
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: sync.task.id })
    return deferFor(60_000, 'Checking the issue on GitHub')
  }
  // Visibility again, after the content was fetched: a change to private before or while it was read is seen.
  const confirmed = await verifyRepository(config, sync)
  if ('outcome' in confirmed) return confirmed.outcome

  if (sync.task.deletedAt) {
    if (issue.state === 'closed') return DONE
    // The close is recorded as in flight first: if GitHub applies it and the answer is lost, the closed issue still
    // reads as our own write, so restoring the task (09A Undo) reopens the issue instead of importing "closed".
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ pushInFlight: taskGithubIssue.pushInFlight })
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.id, link.id))
        .for('update')
      await assertLeaseIn(tx, op)
      await tx
        .update(taskGithubIssue)
        .set({ pushInFlight: { ...(current?.pushInFlight ?? {}), open: false } })
        .where(eq(taskGithubIssue.id, link.id))
    })
    const answer = await withWriteAuth(config, op, link, op.actorUserId, (ctx) =>
      patchIssue(ctx, link.repoId, link.issueNumber!, { state: 'closed', state_reason: 'not_planned' })
    )
    await writeBack(op, sync, issue, answer, ['open'], null)
    return DONE
  }

  if (!(await confirmMissingLabels(config, sync, issue))) return deferFor(10_000, 'Checking the labels on GitHub')
  const applied = await applyAsInstallation(
    link.installationRowId!,
    { issue, repository: confirmed.repository },
    (tx, ctx) => {
      ctx.noPushQueue = true
      ctx.readBasedOn = { remoteUpdatedAt: link.remoteUpdatedAt, remoteState: link.remoteState }
      return applyIssueRead(tx, ctx)
    }
  )
  // The installation went away, the link paused (the repository turned private) or broke, or a newer delivery was
  // applied meanwhile: look again.
  if (!applied?.result) return deferFor(10_000, 'Waiting for GitHub')
  const merged = applied.result
  const push = Object.fromEntries(
    Object.entries(merged.push).filter(([field, value]) => value !== undefined && !(field in merged.conflicts))
  ) as Partial<IssueFields>
  if (!Object.keys(push).length) {
    // Nothing left to write: an earlier attempt's marker (its answer lost) is retired, so a later GitHub edit back to
    // that value is never mistaken for our echo.
    await db.transaction(async (tx) => {
      await tx
        .select({ id: taskGithubIssue.id })
        .from(taskGithubIssue)
        .where(eq(taskGithubIssue.id, link.id))
        .for('update')
      await assertLeaseIn(tx, op)
      await tx
        .update(taskGithubIssue)
        .set({ pushInFlight: null, syncError: null, syncErrorAt: null })
        .where(eq(taskGithubIssue.id, link.id))
    })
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

  const labelOps = { add: [] as string[], remove: [] as string[] }
  for (const prefix of ['type', 'priority'] as const) {
    const value = push[prefix]
    if (!value) continue
    const changes = labelChanges(labelNames(issue), prefix, value)
    labelOps.add.push(...changes.add)
    labelOps.remove.push(...changes.remove)
    pushed.push(prefix)
  }
  for (const name of labelOps.add) await ensureLabel(config, op, link, name)

  let addLogins: string[] = []
  let removeLogins: string[] = []
  // What the issue's assignees should be after these writes: the ones read, with Veerify's adds and removes. Only that
  // becomes the snapshot; anyone else GitHub's answer shows was assigned meanwhile and is read in, not taken as agreed.
  let expectedAssignees: number[] | undefined
  let requestedAdds: number[] = []
  let requestedRemoves: number[] = []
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
    const removed = onIssue.filter((item) => mappable.has(item.id) && !wanted.has(item.id))
    removeLogins = removed.map((item) => item.login)
    requestedAdds = [...logins.keys()]
    requestedRemoves = removed.map((item) => item.id)
    pushed.push('assignees')
  }

  // What is being written, recorded first (under the lease): its echo may arrive before the answer.
  const inFlight: Record<string, unknown> = {}
  if (patch.title !== undefined) inFlight.title = patch.title
  if (patch.body !== undefined) inFlight.description = patch.body
  if (patch.state !== undefined) inFlight.open = patch.state === 'open'
  if (pushed.includes('type')) inFlight.type = push.type
  if (pushed.includes('priority')) inFlight.priority = push.priority
  if (pushed.includes('assignees')) {
    const removedIds = new Set(requestedRemoves)
    inFlight.assignees = sortedIds(
      [...issueAssignees(issue).map((item) => item.id), ...requestedAdds].filter((id) => !removedIds.has(id))
    )
  }
  await db.transaction(async (tx) => {
    // The link row before the op row, as deliveries (which may queue this op) and write-backs lock them.
    await tx
      .select({ id: taskGithubIssue.id })
      .from(taskGithubIssue)
      .where(eq(taskGithubIssue.id, link.id))
      .for('update')
    await assertLeaseIn(tx, op)
    await tx.update(taskGithubIssue).set({ pushInFlight: inFlight }).where(eq(taskGithubIssue.id, link.id))
  })

  // The marker's fields whose writes all went through: a disconnect after them keeps those markers (`PausedError`).
  const sent = new Set<string>()
  // The label fields this push changed a label of on GitHub: only those can have an echo.
  const mutated = new Set<'type' | 'priority'>()
  const markMutated = (name: string) => {
    for (const prefix of ['type', 'priority'] as const) if (prefixed(name, prefix) !== null) mutated.add(prefix)
  }
  const atTarget = (labels: string[], prefix: 'type' | 'priority') => {
    const left = labelChanges(labels, prefix, push[prefix]!)
    return !left.add.length && !left.remove.length
  }
  const answer = await withWriteAuth(config, op, link, op.actorUserId, async (ctx, as) => {
    let latest = issue
    // A label field counts as sent once this push changed it and GitHub's label set holds its value, even if a later
    // label write stops. At its value without a write of ours, someone else put it there: there is no echo to expect.
    const markLabelsAtTarget = () => {
      const names = labelNames(latest)
      for (const prefix of ['type', 'priority'] as const) {
        if (mutated.has(prefix) && atTarget(names, prefix)) sent.add(prefix)
      }
    }
    // The new label first, then the old ones: a failure in between leaves both, never neither (which would read as a
    // change on GitHub). The label set GitHub answers is the one written back.
    if (labelOps.add.length) {
      const labels = await addLabels(ctx, link.repoId, link.issueNumber!, labelOps.add)
      if (Array.isArray(labels)) latest = { ...latest, labels }
      labelOps.add.forEach(markMutated)
      markLabelsAtTarget()
    }
    let missing = false
    for (const name of labelOps.remove) {
      try {
        const labels = await removeLabel(ctx, link.repoId, link.issueNumber!, name)
        if (Array.isArray(labels)) latest = { ...latest, labels }
      } catch (error) {
        // A person's token may only not see it.
        if (!goneForInstallation(error, as)) throw error
        // Removed from the issue meanwhile, or renamed (`priority:high` to `priority:urgent`): only the issue tells.
        missing = true
        continue
      }
      markMutated(name)
      markLabelsAtTarget()
    }
    if (missing) {
      latest = await getIssue(await readContext(config, link), link.repoId, link.issueNumber!)
      markLabelsAtTarget()
    }
    if (addLogins.length) latest = await addAssignees(ctx, link.repoId, link.issueNumber!, addLogins)
    if (removeLogins.length) latest = await removeAssignees(ctx, link.repoId, link.issueNumber!, removeLogins)
    if (pushed.includes('assignees')) sent.add('assignees')
    if (Object.keys(patch).length) latest = await patchIssue(ctx, link.repoId, link.issueNumber!, patch)
    return latest
  }).catch((error: unknown) => {
    if (error instanceof PausedError) throw new PausedError(Object.keys(inFlight).filter((field) => sent.has(field)))
    throw error
  })
  if (pushed.includes('assignees')) {
    // Only what GitHub's answer confirms counts as agreed: an assignee it skipped (someone who cannot be assigned in
    // this repository) stays a Veerify-side change, kept on the task and shown as a sync error.
    const answered = new Set(issueAssignees(answer).map((item) => item.id))
    const confirmedAdds = requestedAdds.filter((id) => answered.has(id))
    const confirmedRemoves = new Set(requestedRemoves.filter((id) => !answered.has(id)))
    const readIds = issueAssignees(issue).map((item) => item.id)
    expectedAssignees = sortedIds([...readIds, ...confirmedAdds].filter((id) => !confirmedRemoves.has(id)))
    const skipped = requestedAdds.length - confirmedAdds.length + requestedRemoves.length - confirmedRemoves.size
    if (skipped > 0 && !refused) {
      refused = 'GitHub did not accept every assignee change (someone may not be assignable in this repository).'
    }
  }
  // A label field GitHub does not show at its value (changed there meanwhile) is not agreed: its snapshot stays, so the
  // next run merges GitHub's value against the old one, and a change on both sides is a conflict.
  const answeredLabels = labelNames(answer)
  const unconfirmed = pushed.filter(
    (field) => (field === 'type' || field === 'priority') && !atTarget(answeredLabels, field)
  )
  const agreed = pushed.filter((field) => !unconfirmed.includes(field))
  await writeBack(op, sync, issue, answer, agreed, refused, expectedAssignees)
  if (unconfirmed.length) return deferFor(60_000, 'Checking the labels on GitHub')
  return refused ? { kind: 'refused', message: refused } : DONE
}

// ---------------------------------------------------------------------------------------------------------------
// Issue create

/**
 * Whether an earlier attempt (a timeout, a 5xx, a worker that stopped) created the issue without its answer reaching
 * Veerify: every issue of the repository created since that attempt started is listed and the one carrying its marker
 * is adopted through the inbound read. `unknown` when the listing could not reach back that far: then nothing is
 * posted again until it can tell.
 */
async function recoverEarlierCreate(
  config: GithubAppConfig,
  sync: SyncLink
): Promise<'adopted' | 'absent' | 'unknown'> {
  const { link } = sync
  const read = await readContext(config, link)
  const { issues, complete } = await listIssuesCreatedSince(
    read,
    link.repoId,
    attemptListingSince(link.createAttemptAt!)
  )
  const candidates = issues.filter((item) => !item.pull_request)
  const matches = candidates.filter(
    (item) => attemptMarkerOf(item.body) === link.createAttemptId && writtenByAttempt(item, link.createAttemptBy)
  )
  // More than one carries the marker (someone copied it): which one is ours cannot be told, so the create waits.
  if (new Set(matches.map((item) => item.id)).size > 1) return 'unknown'
  const ours = matches[0]
  if (ours) {
    // Its visibility again, after the listing: content listed after a change to private is never applied.
    const confirmed = await verifyRepository(config, sync)
    if ('outcome' in confirmed) return 'unknown'
    await applyAsInstallation(link.installationRowId!, { issue: ours, repository: confirmed.repository }, (tx, ctx) =>
      applyIssueRead(tx, ctx)
    )
    const [after] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id))
    return after?.state === 'linked' ? 'adopted' : 'unknown'
  }
  // An issue that may be the earlier attempt's with its marker edited away (same title, by the login it was posted
  // as): posting again could duplicate it, so the create waits and says so.
  // Issues already linked to a task are someone's attempt that was recognised, never this one.
  const lookalikes = candidates.filter(
    (item) => item.title === link.snapTitle && writtenByAttempt(item, link.createAttemptBy)
  )
  if (lookalikes.length) {
    const linked = await db
      .select({ nodeId: taskGithubIssue.issueNodeId })
      .from(taskGithubIssue)
      .where(
        inArray(
          taskGithubIssue.issueNodeId,
          lookalikes.map((item) => item.node_id)
        )
      )
    const taken = new Set(linked.map((row) => row.nodeId))
    if (lookalikes.some((item) => !taken.has(item.node_id))) return 'unknown'
  }
  return complete ? 'absent' : 'unknown'
}

/**
 * `issue_create`: posts the task as a new issue of the link's repository and links it (pending → linked). Every POST is
 * an attempt recorded first (time, login, id) and carries its marker; before posting again the earlier attempt is
 * looked for, so a lost answer never makes two issues.
 */
export async function createIssueForOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state !== 'pending_create') return DONE
  if (sync.paused) {
    // Its repository is gone or unreachable: say so, so the post's list offers Retry (which can move it, 07C2).
    if (sync.paused === 'not_connected' || sync.paused === 'access_lost') {
      await setSyncError(sync.task.id, 'The repository is no longer connected, so the issue was not created.')
    }
    return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  }
  // Asked for just before the repository was switched to one-way: switching back queues the create again.
  if (sync.oneWay) throw new OneWayError()
  const { link } = sync
  // Filed from feedback (07C2): created as the app, whoever edited the task meanwhile.
  const actorUserId = link.createAsApp ? null : op.actorUserId
  const verified = await verifyRepository(config, sync)
  if ('outcome' in verified) return verified.outcome
  if (link.createAttemptAt && link.createAttemptId) {
    const earlier = await recoverEarlierCreate(config, sync)
    if (earlier === 'adopted') return DONE
    if (earlier === 'unknown') {
      await setSyncError(
        sync.task.id,
        'Veerify cannot tell yet whether the issue was created on GitHub; it checks again before posting.'
      )
      return deferFor(PAUSED_RETRY_MS, 'Checking whether the issue was created')
    }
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
  for (const name of labels) await ensureLabel(config, op, link, name)
  const logins = await loginsOfGithubIds(local.assignees)
  const answer = await withWriteAuth(config, op, link, actorUserId, async (ctx, as) => {
    // The attempt, written before the POST: only an issue carrying its marker is ever adopted (its echo, or after a
    // lost answer).
    const attemptId = randomUUID()
    const writer = await writerOf(config, as, actorUserId)
    const marked = await db.transaction(async (tx) => {
      const rows = await tx
        .update(taskGithubIssue)
        .set({
          snapTitle: local.title,
          snapBody: local.description,
          snapOpen: true,
          snapTypeLabel: local.type,
          snapPriorityLabel: local.priority,
          snapAssigneeIds: local.assignees,
          createAttemptAt: new Date(),
          createAttemptBy: writer,
          createAttemptId: attemptId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(taskGithubIssue.id, link.id),
            eq(taskGithubIssue.state, 'pending_create'),
            // Still where this worker read it: a feedback retry may have moved it meanwhile (07C2).
            eq(taskGithubIssue.repoId, link.repoId)
          )
        )
        .returning({ id: taskGithubIssue.id })
      // Recorded only while this worker still holds the op (a worker whose lease ran out changes nothing).
      await assertLeaseIn(tx, op)
      return rows
    })
    // Adopted or removed meanwhile: post nothing.
    if (!marked.length) return null
    try {
      return await createIssue(ctx, link.repoId, {
        title: local.title,
        body: withAttemptMarker(local.description, attemptId),
        labels,
        assignees: [...logins.values()],
      })
    } catch (error) {
      // Stopped before the POST (one-way, or the repository disconnected meanwhile): this attempt sent nothing, so it
      // is forgotten and may move (a retry against another repository is not mistaken for an ambiguous send).
      if (error instanceof OneWayError || error instanceof PausedError) {
        await db
          .update(taskGithubIssue)
          .set({ createAttemptAt: null, createAttemptBy: null, createAttemptId: null })
          .where(and(eq(taskGithubIssue.id, link.id), eq(taskGithubIssue.createAttemptId, attemptId)))
      }
      throw error
    }
  })
  if (!answer) return DONE
  let feedbackChanges: FeedbackChange[] = []
  const announcements: (() => Promise<void>)[] = []
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: answer.number }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
    await assertLeaseIn(tx, op)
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
        // The issue as GitHub made it: labels or assignees it dropped (a person without push access) differ from the
        // task, so the push that follows adds them with the installation token.
        snapTitle: fields.title,
        snapBody: fields.description,
        snapOpen: fields.open,
        snapStateReason: answer.state_reason ?? null,
        snapAssigneeIds: fields.assignees,
        snapTypeLabel: typeFromLabels(answerLabels) ?? '',
        snapPriorityLabel: priorityFromLabels(answerLabels) ?? '',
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
    // In the same transaction: whatever differs now (a Done task, labels or assignees GitHub dropped, edits made
    // meanwhile, the marker in the body) is pushed next, even if this worker stops right after.
    await enqueueSyncOp(tx, { kind: 'issue_push', taskId: sync.task.id, actorUserId })
    // Feedback filed as "Task + GitHub issue" moves to in progress now that its issue exists (07C2).
    feedbackChanges = await feedbackInProgressForTask(tx, sync.task.id)
  })
  announceAfter(announcements, feedbackChanges)
  for (const announce of announcements) await announce()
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
  repository: VerifiedRepository,
  action: 'created' | 'edited' | 'deleted',
  comment: GithubCommentPayload
) {
  await applyAsInstallation(
    link.installationRowId!,
    { action, issue: issueStub(link), comment, repository },
    (tx, ctx) => {
      ctx.action = action
      return applyCommentEvent(tx, ctx)
    }
  )
}

/**
 * Links our comment row to the comment GitHub created, under the issue lock and the op's lease, unless the row moved
 * on meanwhile (no longer pending, and not already linked to this comment by its echo).
 */
async function linkPostedComment(
  op: SyncOpRow,
  sync: SyncLink,
  taskCommentId: string,
  answer: GithubCommentPayload
): Promise<string | null> {
  const { link } = sync
  return db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [row] = await tx
      .select()
      .from(taskGithubComment)
      .where(eq(taskGithubComment.taskCommentId, taskCommentId))
      .for('update')
    await assertLeaseIn(tx, op)
    if (!row || row.issueLinkId !== link.id) return null
    // Hidden while it was being posted: it gets its id and stays `deleting`, so the delete queued with the hide removes
    // it from GitHub.
    const hidden = row.state === 'deleting' && !row.githubCommentId
    if (row.state === 'deleted') return null
    if (row.state !== 'pending' && !hidden && row.githubCommentId !== answer.id) return null
    const keepNewer = row.remoteUpdatedAt && row.remoteUpdatedAt.getTime() > Date.parse(answer.updated_at)
    // Hidden meanwhile (before or after an echo already gave it this id): it stays `deleting`.
    const state = hidden || row.state === 'deleting' ? 'deleting' : 'linked'
    await tx
      .update(taskGithubComment)
      .set({
        githubCommentId: answer.id,
        state,
        ...(keepNewer ? {} : { snapBody: answer.body ?? '', remoteUpdatedAt: new Date(answer.updated_at) }),
        updatedAt: new Date(),
      })
      .where(eq(taskGithubComment.taskCommentId, taskCommentId))
    if (hidden) {
      await enqueueSyncOp(tx, {
        kind: 'comment_delete',
        taskId: link.taskId,
        taskCommentId,
        actorUserId: op.actorUserId,
      })
    }
    return state
  })
}

/**
 * Whether an earlier attempt posted the comment without its answer reaching Veerify: the issue's comments since the
 * attempt started are listed and the one carrying its marker is the one. `unknown` when the listing was cut short.
 */
async function findPostedComment(
  config: GithubAppConfig,
  link: TaskGithubIssueRow,
  row: typeof taskGithubComment.$inferSelect
): Promise<GithubCommentPayload | 'absent' | 'unknown'> {
  if (!row.postAttemptAt || !row.postAttemptId) return 'absent'
  const read = await readContext(config, link)
  const { comments, complete } = await listComments(
    read,
    link.repoId,
    link.issueNumber!,
    attemptListingSince(row.postAttemptAt)
  )
  const matches = comments.filter(
    (item) =>
      attemptMarkerOf(item.body) === row.postAttemptId &&
      writtenByAttempt(item, row.postAttemptBy) &&
      createdAfterAttempt(item, row.postAttemptAt)
  )
  // More than one carries the marker (someone copied it): which one is ours cannot be told, so nothing is posted again
  // and nothing is adopted until a person looks.
  if (new Set(matches.map((item) => item.id)).size > 1) return 'unknown'
  if (matches[0]) return matches[0]
  return complete ? 'absent' : 'unknown'
}

/**
 * Deletes our mirror of a comment on GitHub. The row is `deleting` before the DELETE (set already with the change
 * that hid the comment, or here), so a delete echo only completes it and never touches the task comment.
 */
async function deleteMirror(
  config: GithubAppConfig,
  op: SyncOpRow,
  sync: SyncLink,
  row: typeof taskGithubComment.$inferSelect
) {
  const { link } = sync
  const githubCommentId = row.githubCommentId!
  if (row.state !== 'deleting') {
    await db
      .update(taskGithubComment)
      .set({ state: 'deleting', updatedAt: new Date() })
      .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), eq(taskGithubComment.state, 'linked')))
  }
  await withWriteAuth(config, op, link, op.actorUserId, async (ctx, as) => {
    try {
      await deleteComment(ctx, link.repoId, githubCommentId)
    } catch (error) {
      // Gone already, as the installation sees it.
      if (!goneForInstallation(error, as)) throw error
    }
  })
  await db.transaction(async (tx) => {
    await tx
      .select({ id: taskGithubComment.taskCommentId })
      .from(taskGithubComment)
      .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
      .for('update')
    await assertLeaseIn(tx, op)
    await tx
      .update(taskGithubComment)
      .set({ state: 'deleted', updatedAt: new Date() })
      .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), eq(taskGithubComment.state, 'deleting')))
  })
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
  // GitHub → Veerify only, or queued before the direction last changed (07C): never sent, so it ends here, before any
  // wait for a create or a recovery listing (`settleStoppedOp`).
  if (
    sync.oneWay ||
    (op.directionRevision !== null && sync.directionRevision !== null && op.directionRevision < sync.directionRevision)
  ) {
    throw new OneWayError()
  }
  if (sync.link.state === 'pending_create') return deferFor(60_000, 'The issue is being created')
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  const verified = await verifyRepository(config, sync)
  if ('outcome' in verified) return verified.outcome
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
  // A post without its answer yet: pending, or hidden (`deleting`) while it was being posted.
  const unanswered = row && !row.githubCommentId && (row.state === 'pending' || row.state === 'deleting')
  if (row && unanswered && row.postAttemptId) {
    // An earlier attempt may have posted it without an answer: adopt it rather than post twice (or delete it).
    const found = await findPostedComment(config, link, row)
    if (found === 'unknown') return deferFor(PAUSED_RETRY_MS, 'Checking whether the comment was posted')
    if (found !== 'absent') {
      const state = await linkPostedComment(op, sync, row.taskCommentId, found)
      row = { ...row, state: state ?? row.state, githubCommentId: found.id, snapBody: found.body ?? '' }
    }
  }
  // Changed while the repository synced one-way (07C): only the earlier attempt is settled above; nothing newer is
  // sent until the comment changes again in two-way. A post that never landed is forgotten (a later two-way change
  // posts it then).
  if (row?.oneWayChangedAt) {
    // A delete that may have landed earlier: GitHub says whether the copy is still there.
    if (row.state === 'deleting' && row.githubCommentId) await settleUncertainDelete(config, link, row)
    if (!row.githubCommentId) {
      await db
        .delete(taskGithubComment)
        .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), isNull(taskGithubComment.githubCommentId)))
    }
    return DONE
  }
  if (row && !row.githubCommentId && (row.state === 'deleting' || (row.state === 'pending' && !wanted))) {
    await db
      .delete(taskGithubComment)
      .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), isNull(taskGithubComment.githubCommentId)))
    if (!wanted) return DONE
    row = null
  }

  if (row && (row.state === 'deleting' || (!wanted && row.state === 'linked')) && row.githubCommentId) {
    await deleteMirror(config, op, sync, row)
    if (!wanted) return DONE
    row = { ...row, state: 'deleted' }
  }
  if (!wanted) return DONE
  if (!row || row.state === 'deleted' || row.state === 'pending') {
    return postComment(config, op, sync, comment!, row)
  }
  return editComment(config, op, sync, verified.repository, comment!, row)
}

/**
 * A mirror left `deleting` by a delete that may or may not have reached GitHub (07C, after a one-way change): read the
 * comment with the installation token and record what GitHub has (`linked` while it is there, `deleted` when gone),
 * without sending anything.
 */
async function settleUncertainDelete(
  config: GithubAppConfig,
  link: TaskGithubIssueRow,
  row: typeof taskGithubComment.$inferSelect
) {
  let state: 'linked' | 'deleted'
  try {
    await getComment(await readContext(config, link), link.repoId, row.githubCommentId!)
    state = 'linked'
  } catch (error) {
    if (!(error instanceof GithubApiError) || (error.status !== 404 && error.status !== 410)) throw error
    state = 'deleted'
  }
  await db
    .update(taskGithubComment)
    .set({ state, updatedAt: new Date() })
    .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), eq(taskGithubComment.state, 'deleting')))
}

async function postComment(
  config: GithubAppConfig,
  op: SyncOpRow,
  sync: SyncLink,
  comment: typeof taskComment.$inferSelect,
  mirror: typeof taskGithubComment.$inferSelect | null
): Promise<OpOutcome> {
  const { link } = sync
  // The issue at the link's number must still be ours (a transfer leaves another issue or none there).
  try {
    const issue = await getIssue(await readContext(config, link), link.repoId, link.issueNumber!)
    if (issue.node_id !== link.issueNodeId) throw new GithubApiError(404, 'Another issue has this number')
  } catch (error) {
    if (!issueGone(error) && !(error instanceof GithubApiError && error.status === 404)) throw error
    await enqueueSyncOp(db, { kind: 'issue_read', taskId: link.taskId })
    return deferFor(60_000, 'Checking the issue on GitHub')
  }
  const name = await authorName(comment.authorUserId)
  const answer = await withWriteAuth(config, op, link, comment.authorUserId, async (ctx, as) => {
    const text = await commentText(comment.body, as === 'installation' ? name : null)
    // The attempt, written before the POST: only a comment carrying its marker is ever adopted as ours.
    const attemptId = randomUUID()
    const attempt = {
      state: 'pending',
      githubCommentId: null,
      snapBody: text,
      postAttemptAt: new Date(),
      postAttemptBy: await writerOf(config, as, comment.authorUserId),
      postAttemptId: attemptId,
      updatedAt: new Date(),
    }
    // Recorded only while the comment is still public, live and as read, its mirror as read, and the op still this
    // worker's: a comment hidden (or a mirror changed) by now is not posted. One hidden after this commits is still
    // posted, but its mirror is then `deleting`, and the delete queued with the hide removes it from GitHub.
    const recorded = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(taskComment).where(eq(taskComment.id, comment.id)).for('update')
      if (!current || current.deletedAt || current.internal || current.body !== comment.body) return false
      const [now] = await tx
        .select()
        .from(taskGithubComment)
        .where(eq(taskGithubComment.taskCommentId, comment.id))
        .for('update')
      if (
        (now?.state ?? null) !== (mirror?.state ?? null) ||
        (now?.githubCommentId ?? null) !== (mirror?.githubCommentId ?? null)
      ) {
        return false
      }
      await assertLeaseIn(tx, op)
      await tx
        .insert(taskGithubComment)
        .values({ taskCommentId: comment.id, issueLinkId: link.id, ...attempt })
        .onConflictDoUpdate({ target: taskGithubComment.taskCommentId, set: attempt })
      return true
    })
    if (!recorded) return null
    return createComment(ctx, link.repoId, link.issueNumber!, withAttemptMarker(text, attemptId))
  })
  // Changed meanwhile: the op runs again with what is there now.
  if (!answer) return deferFor(1_000, 'The comment changed')
  await linkPostedComment(op, sync, comment.id, answer)
  return DONE
}

async function editComment(
  config: GithubAppConfig,
  op: SyncOpRow,
  sync: SyncLink,
  repository: VerifiedRepository,
  comment: typeof taskComment.$inferSelect,
  row: typeof taskGithubComment.$inferSelect
): Promise<OpOutcome> {
  const { link } = sync
  const via = stripViaVeerifyPrefix(stripAttemptMarker(row.snapBody))
  const local = await commentText(comment.body, via ? via.name : null)
  if (normalizeGithubText(local) === normalizeGithubText(row.snapBody)) return DONE
  const read = await readContext(config, link)
  let remote: GithubCommentPayload
  try {
    remote = await getComment(read, link.repoId, row.githubCommentId!)
  } catch (error) {
    if (!(error instanceof GithubApiError && error.status === 404)) throw error
    // Deleted on GitHub: a delete wins over an edit racing it.
    const at = new Date().toISOString()
    await applyCommentRead(link, repository, 'deleted', { id: row.githubCommentId!, created_at: at, updated_at: at })
    return DONE
  }
  const merged = mergeComment(
    { body: local, updatedAt: comment.updatedAt },
    { body: remote.body ?? '', updatedAt: new Date(remote.updated_at) },
    row.snapBody
  )
  if (merged.action !== 'push') {
    // Visibility again, after the comment was fetched: a change to private before or while it was read is seen.
    const confirmed = await verifyRepository(config, sync)
    if ('outcome' in confirmed) return confirmed.outcome
    await applyCommentRead(link, confirmed.repository, 'edited', remote)
    return DONE
  }
  // Ours posted with the installation token is edited with it; a person's own comment with their token.
  const answer = await withWriteAuth(config, op, link, via ? null : comment.authorUserId, (ctx) =>
    updateComment(ctx, link.repoId, row.githubCommentId!, local)
  )
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx
      .select()
      .from(taskGithubComment)
      .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
      .for('update')
    await assertLeaseIn(tx, op)
    // A newer edit (or a delete) applied meanwhile wins.
    if (!current || current.state !== 'linked' || current.githubCommentId !== row.githubCommentId) return
    if (current.remoteUpdatedAt && current.remoteUpdatedAt.getTime() > Date.parse(answer.updated_at)) return
    await tx
      .update(taskGithubComment)
      .set({ snapBody: answer.body ?? '', remoteUpdatedAt: new Date(answer.updated_at), updatedAt: new Date() })
      .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
  })
  return DONE
}
