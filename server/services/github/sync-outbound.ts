import { and, eq, inArray } from 'drizzle-orm'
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
import { enqueueSyncOp, holdLease, type SyncOpRow } from './outbox'
import { githubIdsOfUsers, githubLoginsOfUsers, projectUsersByGithubId } from './people'
import { lockWorkspaceRepositories } from './repo-lock'
import { attemptListingSince, madeByAttempt } from './attempts'
import { applyAsInstallation } from './sync-apply'
import {
  applyCommentEvent,
  applyIssueRead,
  issueStateOf,
  lockRepositoryConnections,
  publishProjectsAfter,
  refreshRepositoryName,
  type Tx,
} from './sync-inbound'
import { connectionSharesContent, visibilityOf, type RepoVisibility } from './sharing'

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
    if (!connection) paused = 'not_connected'
    else if (connection.accessLostAt) paused = 'access_lost'
    else if (!connectionSharesContent(connection)) paused = 'not_shared'
  }
  return { link: row.link, task: row.task, organizationId: row.organizationId, paused }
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
 * The link's repository resolved by id with the installation token (ETag-cached, so mostly a free 304). A new name is
 * applied to the installation's connections and links first and the op runs again with it; a repository the
 * installation cannot reach defers the op (its webhooks mark access lost). Visibility from here is what reads apply.
 */
export async function verifyRepository(
  config: GithubAppConfig,
  link: TaskGithubIssueRow
): Promise<{ repository: VerifiedRepository } | { outcome: OpOutcome }> {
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
  if (found.full_name !== link.repoFullName) {
    await applyAsInstallation(
      link.installationRowId!,
      { repository: { id: link.repoId, full_name: found.full_name } },
      async (tx, ctx) => {
        await lockRepositoryConnections(tx, ctx.installation, [link.repoId])
        publishProjectsAfter(
          ctx,
          await refreshRepositoryName(tx, ctx.installation.id, { id: link.repoId, fullName: found.full_name })
        )
      }
    )
    return { outcome: deferFor(1_000, 'The repository was renamed') }
  }
  return { repository: { id: found.id, full_name: found.full_name, visibility: visibilityOf(found) ?? 'private' } }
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
  const ctx = (auth: WriteAuth): CallContext => ({
    config,
    auth: auth.auth,
    quotaKey: auth.as === 'installation' ? link.installationRowId! : undefined,
  })
  await holdLease(op)
  try {
    return await write(ctx(first), first.as)
  } catch (error) {
    if (first.as !== 'user' || !retryAsInstallation(error)) throw error
    const fallback = await installationAuth(config, link.installationRowId!, link.repoId)
    await holdLease(op)
    return write(ctx(fallback), fallback.as)
  }
}

/** The GitHub login a write appears as: the person's own login, or the App's bot. */
async function writerLogin(config: GithubAppConfig, as: WriteAuth['as'], userId: string | null): Promise<string> {
  if (as === 'user' && userId) {
    const [row] = await db.select({ login: user.githubLogin }).from(user).where(eq(user.id, userId))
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
 * Moves the snapshot of the pushed fields to what GitHub answered, under the repository and issue locks, and sets or
 * clears the sync error. Only while the link is still at the address that was written to, and only when no newer
 * state of the issue was applied meanwhile (a delivery that already converged or changed these fields): then the
 * snapshot is left to that state and the push runs once more to look again.
 */
async function writeBack(
  sync: SyncLink,
  answer: GithubIssuePayload,
  pushed: (keyof IssueFields)[],
  error: string | null
) {
  const { link } = sync
  let again = false
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id)).for('update')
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
      syncedAt: new Date(),
      updatedAt: new Date(),
    }
    const answeredAt = new Date(answer.updated_at)
    if (current.remoteUpdatedAt && current.remoteUpdatedAt.getTime() > answeredAt.getTime()) {
      again = pushed.length > 0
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
      if (pushed.includes('assignees')) set.snapAssigneeIds = fields.assignees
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
  if (again) await enqueueSyncOp(db, { kind: 'issue_push', taskId: link.taskId })
}

/** Records a sync error on the link (a refused push, or a failure the worker retries). */
export async function setSyncError(taskId: string | null, message: string | null) {
  if (!taskId) return
  await db
    .update(taskGithubIssue)
    .set({ syncError: message, syncErrorAt: message ? new Date() : null })
    .where(eq(taskGithubIssue.taskId, taskId))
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
  const { link } = sync
  const verified = await verifyRepository(config, link)
  if ('outcome' in verified) return verified.outcome
  const read = await readContext(config, link)
  let issue: GithubIssuePayload
  try {
    issue = await getIssue(read, link.repoFullName, link.issueNumber!)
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

  if (sync.task.deletedAt) {
    if (issue.state === 'closed') return DONE
    const answer = await withWriteAuth(config, op, link, op.actorUserId, (ctx) =>
      patchIssue(ctx, link.repoFullName, link.issueNumber!, { state: 'closed', state_reason: 'not_planned' })
    )
    await writeBack(sync, answer, ['open'], null)
    return DONE
  }

  const applied = await applyAsInstallation(
    link.installationRowId!,
    { issue, repository: verified.repository },
    (tx, ctx) => {
      ctx.noPushQueue = true
      return applyIssueRead(tx, ctx)
    }
  )
  // The installation went away, the link paused (the repository turned private) or broke, or a newer delivery was
  // applied meanwhile: look again.
  if (!applied?.result) return deferFor(60_000, 'Waiting for GitHub')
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

  const labelOps = { add: [] as string[], remove: [] as string[] }
  for (const prefix of ['type', 'priority'] as const) {
    const value = push[prefix]
    if (!value) continue
    const changes = labelChanges(labelNames(issue), prefix, value)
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

  const answer = await withWriteAuth(config, op, link, op.actorUserId, async (ctx, as) => {
    let latest = issue
    // The new label first, then the old ones: a failure in between leaves both, never neither (which would read as a
    // change on GitHub). The label set GitHub answers is the one written back.
    if (labelOps.add.length) {
      const labels = await addLabels(ctx, link.repoFullName, link.issueNumber!, labelOps.add)
      if (Array.isArray(labels)) latest = { ...latest, labels }
    }
    for (const name of labelOps.remove) {
      try {
        const labels = await removeLabel(ctx, link.repoFullName, link.issueNumber!, name)
        if (Array.isArray(labels)) latest = { ...latest, labels }
      } catch (error) {
        // Removed meanwhile; a person's token may only not see it.
        if (!goneForInstallation(error, as)) throw error
      }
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

/**
 * Looks for the issue an earlier attempt may have created without its answer reaching Veerify (a timeout, a 5xx, a
 * worker that stopped): an issue of the repository with the posted title, by the login that attempt posted as, created
 * since it started. The inbound read adopts it (the same check).
 */
async function adoptEarlierCreate(config: GithubAppConfig, sync: SyncLink, repository: VerifiedRepository) {
  const { link } = sync
  const read = await readContext(config, link)
  const attempt = { at: link.createAttemptAt, by: link.createAttemptBy }
  const since = attemptListingSince(link.createAttemptAt!)
  const candidates = (await listIssuesSince(read, link.repoFullName, since, { maxPages: 2 })).filter(
    (item) => item.title === link.snapTitle && !item.pull_request && madeByAttempt(item, attempt)
  )
  for (const candidate of candidates.reverse()) {
    await applyAsInstallation(link.installationRowId!, { issue: candidate, repository }, (tx, ctx) =>
      applyIssueRead(tx, ctx)
    )
    const [after] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, link.id))
    if (after?.state === 'linked') return true
  }
  return false
}

/**
 * `issue_create`: posts the task as a new issue of the link's repository and links it (pending → linked). An earlier
 * attempt (its marker is written before every POST) is looked for first, so a lost answer never makes two issues.
 */
export async function createIssueForOp(config: GithubAppConfig, op: SyncOpRow): Promise<OpOutcome> {
  const sync = await loadSyncLink(op.taskId)
  if (!sync || sync.link.state !== 'pending_create') return DONE
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  const verified = await verifyRepository(config, link)
  if ('outcome' in verified) return verified.outcome
  if (link.createAttemptAt && (await adoptEarlierCreate(config, sync, verified.repository))) {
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
  const answer = await withWriteAuth(config, op, link, op.actorUserId, async (ctx, as) => {
    // What is posted and who posts it, written before the POST: only an issue matching it is ever adopted (its echo,
    // or after a lost answer).
    const marked = await db
      .update(taskGithubIssue)
      .set({
        snapTitle: local.title,
        snapBody: local.description,
        snapOpen: true,
        snapTypeLabel: local.type,
        snapPriorityLabel: local.priority,
        snapAssigneeIds: local.assignees,
        createAttemptAt: new Date(),
        createAttemptBy: await writerLogin(config, as, op.actorUserId),
        updatedAt: new Date(),
      })
      .where(and(eq(taskGithubIssue.id, link.id), eq(taskGithubIssue.state, 'pending_create')))
      .returning({ id: taskGithubIssue.id })
    // Adopted or removed meanwhile: post nothing.
    if (!marked.length) return null
    return createIssue(ctx, link.repoFullName, {
      title: local.title,
      body: local.description,
      labels,
      assignees: [...logins.values()],
    })
  })
  if (!answer) return DONE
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
 * Links our comment row to the comment GitHub created, under the issue lock, unless the row moved on meanwhile (no
 * longer pending, and not already linked to this comment by its echo). A twin row an echo adopted with this id goes
 * back to pending and gets its own answer.
 */
async function linkPostedComment(sync: SyncLink, taskCommentId: string, answer: GithubCommentPayload) {
  const { link } = sync
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [row] = await tx
      .select()
      .from(taskGithubComment)
      .where(eq(taskGithubComment.taskCommentId, taskCommentId))
      .for('update')
    if (!row || row.issueLinkId !== link.id) return
    if (row.state !== 'pending' && row.githubCommentId !== answer.id) return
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
    const keepNewer = row.remoteUpdatedAt && row.remoteUpdatedAt.getTime() > Date.parse(answer.updated_at)
    await tx
      .update(taskGithubComment)
      .set({
        githubCommentId: answer.id,
        state: 'linked',
        ...(keepNewer ? {} : { snapBody: answer.body ?? '', remoteUpdatedAt: new Date(answer.updated_at) }),
        updatedAt: new Date(),
      })
      .where(eq(taskGithubComment.taskCommentId, taskCommentId))
  })
}

/**
 * A comment of ours whose POST got no answer: found among the issue's comments by the posted text, the login it was
 * posted as and its creation since the attempt started.
 */
async function findPostedComment(
  config: GithubAppConfig,
  link: TaskGithubIssueRow,
  row: typeof taskGithubComment.$inferSelect
) {
  if (!row.postAttemptAt) return null
  const read = await readContext(config, link)
  const { comments } = await listComments(
    read,
    link.repoFullName,
    link.issueNumber!,
    attemptListingSince(row.postAttemptAt)
  )
  const taken = new Set(
    (
      await db
        .select({ id: taskGithubComment.githubCommentId })
        .from(taskGithubComment)
        .where(eq(taskGithubComment.issueLinkId, link.id))
    ).map((item) => item.id)
  )
  const attempt = { at: row.postAttemptAt, by: row.postAttemptBy }
  return (
    comments.find(
      (item) =>
        !taken.has(item.id) &&
        madeByAttempt(item, attempt) &&
        normalizeGithubText(item.body ?? '') === normalizeGithubText(row.snapBody)
    ) ?? null
  )
}

/** Deletes our mirror of a comment on GitHub: marked `deleting` first, so its delete echo leaves the task comment be. */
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
      await deleteComment(ctx, link.repoFullName, githubCommentId)
    } catch (error) {
      // Gone already, as the installation sees it.
      if (!goneForInstallation(error, as)) throw error
    }
  })
  await db
    .update(taskGithubComment)
    .set({ state: 'deleted', updatedAt: new Date() })
    .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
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
  if (sync.paused) return deferFor(PAUSED_RETRY_MS, 'Not syncing')
  const { link } = sync
  const verified = await verifyRepository(config, link)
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
  if (row?.state === 'pending') {
    // An earlier attempt may have posted it without an answer: adopt it rather than post twice.
    const found = await findPostedComment(config, link, row)
    if (found) {
      await linkPostedComment(sync, row.taskCommentId, found)
      row = { ...row, state: 'linked', githubCommentId: found.id, snapBody: found.body ?? '' }
    } else if (!wanted) {
      await db
        .delete(taskGithubComment)
        .where(and(eq(taskGithubComment.taskCommentId, row.taskCommentId), eq(taskGithubComment.state, 'pending')))
      return DONE
    }
  }

  if (row && (row.state === 'deleting' || (!wanted && row.state === 'linked')) && row.githubCommentId) {
    await deleteMirror(config, op, sync, row)
    if (!wanted) return DONE
    row = { ...row, state: 'deleted' }
  }
  if (!wanted) return DONE
  if (!row || row.state === 'deleted' || row.state === 'pending') {
    return postComment(config, op, sync, comment!)
  }
  return editComment(config, op, sync, verified.repository, comment!, row)
}

async function postComment(
  config: GithubAppConfig,
  op: SyncOpRow,
  sync: SyncLink,
  comment: typeof taskComment.$inferSelect
): Promise<OpOutcome> {
  const { link } = sync
  const name = await authorName(comment.authorUserId)
  const answer = await withWriteAuth(config, op, link, comment.authorUserId, async (ctx, as) => {
    const text = await commentText(comment.body, as === 'installation' ? name : null)
    // Written before the POST: only a comment with this text, by this login, created since now is adopted as ours.
    const attempt = {
      state: 'pending',
      githubCommentId: null,
      snapBody: text,
      postAttemptAt: new Date(),
      postAttemptBy: await writerLogin(config, as, comment.authorUserId),
      updatedAt: new Date(),
    }
    await db
      .insert(taskGithubComment)
      .values({ taskCommentId: comment.id, issueLinkId: link.id, ...attempt })
      .onConflictDoUpdate({ target: taskGithubComment.taskCommentId, set: attempt })
    return createComment(ctx, link.repoFullName, link.issueNumber!, text)
  })
  await linkPostedComment(sync, comment.id, answer)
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
    await applyCommentRead(link, repository, 'edited', remote)
    return DONE
  }
  // Ours posted with the installation token is edited with it; a person's own comment with their token.
  const answer = await withWriteAuth(config, op, link, via ? null : comment.authorUserId, (ctx) =>
    updateComment(ctx, link.repoFullName, row.githubCommentId!, local)
  )
  await db.transaction(async (tx) => {
    await lockWorkspaceRepositories(tx, sync.organizationId, [link.repoId])
    await lockGithubIssues(tx, [{ repoId: link.repoId, number: link.issueNumber! }])
    const [current] = await tx
      .select()
      .from(taskGithubComment)
      .where(eq(taskGithubComment.taskCommentId, row.taskCommentId))
      .for('update')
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
