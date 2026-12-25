import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { member } from '~/server/database/schema/auth'
import { project, projectMember } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubIssueMarker,
  githubRepoConnection,
  githubSyncOp,
  taskGithubComment,
  taskGithubIssue,
  type GithubInstallationRow,
  type GithubIssueState,
  type GithubUserRef,
  type TaskGithubIssueRow,
} from '~/server/database/schema/github'
import {
  task,
  taskAssignee,
  taskComment,
  taskLabelAssignment,
  taskMention,
  type TaskConflict,
  type TaskRow,
} from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { LABELS_PER_TASK } from '~/lib/task-labels'
import { autoImportScopeOf, importDefaultsOf, writesToGithub } from '~/lib/github-repo-settings'
import { diffTaskActivity, type TaskActivityEntry } from '~/lib/task-activity'
import { parseMentions } from '~/lib/task-mentions'
import { formatTaskKey, positionBetween, TASK_STATUS_LABELS, type TaskStatus } from '~/lib/tasks'
import { announceFeedbackStatusChange } from '~/server/utils/feedback-status'
import { createLogger } from '~/server/utils/logger'
import { notifyUser } from '~/server/utils/notifications'
import { resolveProjectRole } from '~/server/utils/project-access'
import {
  notifyTaskAssigned,
  notifyTaskFollowers,
  notifyTaskMentioned,
  publishTasksChanged,
} from '~/server/utils/task-realtime'
import { recordTaskActivity } from '~/server/services/tasks/activity'
import { allocateTaskNumber } from '~/server/services/tasks/counter'
import { completeFeedbackForGithubClose } from '~/server/services/tasks/feedback-links'
import { addTaskFollowers } from '~/server/services/tasks/followers'
import { MAX_MENTIONS, syncTaskMentions } from '~/server/services/tasks/mentions'
import { ensureTaskSettings } from '~/server/services/tasks/settings'
import { lockTaskSpaces, projectSpace } from '~/server/services/tasks/space'
import {
  assigneeIdsOf,
  completedAtFor,
  lastPosition,
  snapshotOf,
  spaceInfo,
  startNextOccurrence,
} from '~/server/services/tasks/tasks'
import { lockGithubIssues } from './issue-lock'
import {
  escapeMentionTokens,
  fromGithubMarkdown,
  githubMentionLogins,
  issueAssignees,
  issueToFields,
  hasPriorityLabel,
  issueLabelRefs,
  labelNames,
  normalizeGithubText,
  priorityFromLabels,
  sortedIds,
  typeFromLabels,
  taskToIssueFields,
  stripViaVeerifyPrefix,
  toGithubMarkdown,
  viaVeerifyPrefix,
  type GithubIssuePayload,
  type IssueFields,
} from './mapping'
import { attemptMarkerOf, createdAfterAttempt, stripAttemptMarker, writtenByAttempt } from './attempts'
import {
  announceAfter,
  applyFeedbackIssueDelivery,
  lockDeliveryPosts,
  feedbackInProgressForTask,
  linkFeedbackToImportedTask,
} from './feedback-issue-sync'
import { mergeComment, mergeIssue, mergeLabels, type MergeResult } from './merge'
import {
  applyMappedLabels,
  connectionLabelMap,
  mapForIssue,
  suspendedLabelIds,
  EMPTY_LABEL_MAP,
  mappedIssueLabelIds,
  mappedSnapshot,
  mappedTaskLabelIds,
  type LabelMap,
} from './labels'
import { enqueueSyncOp } from './outbox'
import { githubIdsOfUsers, githubLoginsOfUsers, projectUsersByGithubId, projectUsersByLogin } from './people'
import { resolveIssueProject } from './routing'
import { deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'

/**
 * GitHub → Veerify (Stage 07A, `docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md`, "Inbound"). Runs inside
 * the webhook delivery's transaction (the delivery row is already written), makes no GitHub calls, and leaves what
 * must wait for the commit (notifications, realtime) in `after`. Every query until then goes through `tx`, never the
 * global `db`: a second pool connection held by each concurrent delivery can exhaust the pool and deadlock it. Lock order: delivery row → issue lock → task space.
 */

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const logger = createLogger('github')

/** Work to do once the delivery's transaction has committed. Each never throws. */
export type AfterCommit = () => Promise<void>

export interface DeliveryContext {
  /** The delivering installation, linked to a workspace and read under a share lock. */
  installation: GithubInstallationRow
  /** The webhook's action; `read` when the issue was read from GitHub by the sync worker or the reconcile (07B). */
  action: string | null
  payload: Record<string, unknown>
  after: AfterCommit[]
  /** Set by `applyIssueState`: the merge it applied (the worker pushes what is left on the Veerify side). */
  merged?: MergeResult | null
  /**
   * The worker's own read before a push: what is left to push is pushed by that same op, so no `issue_push` is
   * queued for it.
   */
  noPushQueue?: boolean
  /** The worker's own read before an `issue_labels` push (08B): the labels left to push go out with that same op. */
  noLabelQueue?: boolean
  /** Set by `applyIssueState` (08B): the mapped labels merged, and the issue's mapped labels as read. */
  labelMerge?: {
    merged: number[]
    remote: number[]
    connectionId: string
    /** The mappings the merge used (GitHub label id → Tasks label and node id). */
    mapping: Map<number, { taskLabelId: string; nodeId: string }>
  } | null
  /**
   * A full read of the issue's comments (07B `comments_read`): comments written before the issue became a task are its
   * history and notify nobody.
   */
  readingComments?: boolean
  /** Veerify users this read adds as assignees without notifying them (the catch-up after linking GitHub). */
  quietAssigneeIds?: string[]
  /**
   * For a read: the issue state the link had applied when the read was sent to GitHub. When a delivery applied
   * something else meanwhile (even with the same `updated_at`), the read may be older than it: it is not applied and
   * the issue is read again.
   */
  readBasedOn?: { remoteUpdatedAt: Date | null; remoteState: GithubIssueState | null }
  /**
   * Feedback changes to make once the task's own changes are done; the posts were locked earlier, before the task
   * space (07C2).
   */
  feedbackWork?: (() => Promise<void>)[]
}

/** Issue actions that may make an unlinked issue a task (it may have been assigned or labeled only now). */
const IMPORT_ACTIONS = new Set(['opened', 'assigned', 'labeled', 'edited'])

export interface Repository {
  id: number
  fullName: string
  /** What the delivery says; `null` when it does not say. */
  visibility: RepoVisibility | null
}

export interface Sender {
  id: number | null
  login: string
}

function safeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function parseRepository(value: unknown): Repository | null {
  const repo = value as
    | { id?: unknown; full_name?: unknown; visibility?: unknown; private?: unknown }
    | null
    | undefined
  const id = safeId(repo?.id)
  return id && typeof repo?.full_name === 'string' && repo.full_name
    ? { id, fullName: repo.full_name, visibility: visibilityOf(repo) }
    : null
}

export function parseIssue(value: unknown): GithubIssuePayload | null {
  const issue = value as Partial<GithubIssuePayload> | null | undefined
  if (!issue || typeof issue !== 'object') return null
  if (!safeId(issue.id) || !safeId(issue.number) || typeof issue.node_id !== 'string' || !issue.node_id) return null
  if (typeof issue.title !== 'string' || typeof issue.state !== 'string') return null
  if (typeof issue.updated_at !== 'string' || Number.isNaN(new Date(issue.updated_at).getTime())) return null
  return issue as GithubIssuePayload
}

function parseSender(value: unknown): Sender {
  const sender = value as { id?: unknown; login?: unknown } | null | undefined
  return { id: safeId(sender?.id), login: typeof sender?.login === 'string' ? sender.login : 'GitHub' }
}

function issueRef(repoFullName: string, number: number | null): string {
  return `${repoFullName}#${number ?? '?'}`
}

/**
 * Every delivery names its repository by id: the stored name follows a rename with the next event (paths are always
 * built from the stored name). Only the connections and links of the installation the name came through change: a
 * repository moved to another account (and renamed there) never renames another installation's (or workspace's) rows.
 * The visibility is not refreshed here: see `applyDeliveredVisibility`.
 */
export async function refreshRepositoryName(
  tx: Tx,
  installationRowId: string,
  repo: Pick<Repository, 'id' | 'fullName'>
): Promise<Set<string>> {
  const now = new Date()
  const changed = new Set<string>()
  await tx
    .update(githubRepoConnection)
    .set({ repoFullName: repo.fullName, updatedAt: now })
    .where(
      and(
        eq(githubRepoConnection.installationRowId, installationRowId),
        eq(githubRepoConnection.repoId, repo.id),
        ne(githubRepoConnection.repoFullName, repo.fullName)
      )
    )
  const renamed = await tx
    .update(taskGithubIssue)
    .set({ repoFullName: repo.fullName, updatedAt: now })
    .where(
      and(
        eq(taskGithubIssue.installationRowId, installationRowId),
        eq(taskGithubIssue.repoId, repo.id),
        ne(taskGithubIssue.repoFullName, repo.fullName)
      )
    )
    .returning({ taskId: taskGithubIssue.taskId })
  if (renamed.length) {
    const projects = await tx
      .selectDistinct({ projectId: task.projectId })
      .from(task)
      .where(
        inArray(
          task.id,
          renamed.map((row) => row.taskId)
        )
      )
    for (const row of projects) if (row.projectId) changed.add(row.projectId)
  }
  return changed
}

/**
 * The first locks of every delivery, before any issue lock: the connections of the workspace to the repositories it
 * involves (a transfer's destination too, under whichever installation of the workspace), in row id order. Later reads
 * of them (the sharing check) then never wait while an issue lock is held, and a writer holding a connection row can
 * take an issue lock without deadlocking against a delivery. Lock order everywhere: installation rows → connection
 * rows → issue locks → task space.
 */
export async function lockRepositoryConnections(
  tx: Tx,
  installation: Pick<GithubInstallationRow, 'organizationId'>,
  repoIds: number[]
) {
  if (!repoIds.length) return []
  return tx
    .select({
      id: githubRepoConnection.id,
      projectId: githubRepoConnection.projectId,
      installationRowId: githubRepoConnection.installationRowId,
      repoId: githubRepoConnection.repoId,
      repoVisibility: githubRepoConnection.repoVisibility,
    })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        inArray(githubRepoConnection.repoId, [...new Set(repoIds)]),
        eq(githubInstallation.organizationId, installation.organizationId)
      )
    )
    .orderBy(asc(githubRepoConnection.id))
    .for('no key update', { of: githubRepoConnection })
}

/**
 * The first locks of an issue or comment delivery: the delivering installation's row and the rows of every other
 * installation of its workspace connected to the repositories the delivery concerns (a transfer's destination too),
 * all `for share`, in row id order. Connection writes lock their installation row first and then the connection, so a
 * delivery must not hold a connection while it waits for an installation row (the foreign key of a link moving to
 * another installation takes one). Returns the delivering installation, or null when it is not linked.
 */
export async function lockDeliveryInstallations(
  tx: Tx,
  installationId: number,
  payload: Record<string, unknown>
): Promise<GithubInstallationRow | null> {
  const [own] = await tx
    .select({ id: githubInstallation.id, organizationId: githubInstallation.organizationId })
    .from(githubInstallation)
    .where(eq(githubInstallation.installationId, installationId))
  if (!own) return null
  const changes = (payload.changes ?? {}) as { new_repository?: unknown }
  const repoIds = [parseRepository(payload.repository)?.id, parseRepository(changes.new_repository)?.id].filter(
    (id): id is number => Boolean(id)
  )
  const others = repoIds.length
    ? await tx
        .selectDistinct({ id: githubRepoConnection.installationRowId })
        .from(githubRepoConnection)
        .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
        .where(
          and(inArray(githubRepoConnection.repoId, repoIds), eq(githubInstallation.organizationId, own.organizationId))
        )
    : []
  let delivering: GithubInstallationRow | null = null
  for (const id of [...new Set([own.id, ...others.map((row) => row.id)])].sort()) {
    const [row] = await tx.select().from(githubInstallation).where(eq(githubInstallation.id, id)).for('share')
    if (row?.id === own.id) delivering = row
  }
  // Unlinked meanwhile (the row is gone, or now belongs to another workspace): nothing to do.
  return delivering && delivering.organizationId === own.organizationId ? delivering : null
}

/**
 * What a webhook may do to a stored visibility: make it more restrictive only. A delivery saying private or internal
 * marks public (or unknown) connections so; one saying public never unlocks anything (it may be late, or older than a
 * change to private): a connection stored private, internal or unknown gets a `repo_read` op instead, so 07B's worker
 * reads the repository from GitHub with the installation token, the only source (with the picker's listing and an
 * admin's explicit confirmation) that may make it public. Returns the projects whose connections changed.
 */
export async function applyDeliveredVisibility(
  tx: Tx,
  connections: { id: string; projectId: string; repoVisibility: string | null }[],
  incoming: RepoVisibility | null
): Promise<Set<string>> {
  const changed = new Set<string>()
  if (!incoming) return changed
  const now = new Date()
  for (const connection of connections) {
    if (incoming !== 'public') {
      // Counted even when it changes nothing: a repository read that asked GitHub before this is stale now.
      const tighten = connection.repoVisibility === null || connection.repoVisibility === 'public'
      await tx
        .update(githubRepoConnection)
        .set({
          visibilityRevision: sql`${githubRepoConnection.visibilityRevision} + 1`,
          ...(tighten ? { repoVisibility: incoming, updatedAt: now } : {}),
        })
        .where(eq(githubRepoConnection.id, connection.id))
      if (tighten) changed.add(connection.projectId)
    } else if (connection.repoVisibility !== 'public') {
      // Folded into a pending read with a new revision: a read already in flight with an answer now stale runs again.
      await enqueueSyncOp(tx, { kind: 'repo_read', connectionId: connection.id })
    }
  }
  return changed
}

/**
 * Tells open boards of these projects to refetch after the delivery commits: what tasks show of their GitHub issue
 * (repository name, sync state) changed without their task rows changing.
 */
export function publishProjectsAfter(ctx: { after: AfterCommit[] }, projectIds: Iterable<string>) {
  for (const projectId of new Set(projectIds)) ctx.after.push(() => publishTasksChanged(projectSpace(projectId)))
}

/** The link of an issue, by node id or by repository and number, locked for the delivery. */
async function findLink(
  tx: Tx,
  organizationId: string,
  nodeId: string,
  repoId: number,
  number: number
): Promise<TaskGithubIssueRow | null | 'foreign'> {
  const [found] = await tx
    .select({ id: taskGithubIssue.id, organizationId: project.organizationId })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      or(
        eq(taskGithubIssue.issueNodeId, nodeId),
        and(eq(taskGithubIssue.repoId, repoId), eq(taskGithubIssue.issueNumber, number))
      )
    )
    .limit(1)
  if (!found) return null
  // Another workspace's link: never locked from here (this delivery holds only its own workspace's repository lock,
  // S13), never touched, and the issue is not imported again (one task per issue).
  if (found.organizationId !== organizationId) return 'foreign'
  const [link] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, found.id)).for('update')
  return link ?? null
}

/** Whether a delivery names the issue where its link has it now (repository id and number). */
function atLinkAddress(link: TaskGithubIssueRow, repo: Pick<Repository, 'id'>, issue: GithubIssuePayload): boolean {
  return link.repoId === repo.id && link.issueNumber === issue.number
}

/** The actor of a delivery: the Veerify user behind the sender when they can open the project, else the login. */
async function actorFor(tx: Tx, projectId: string, sender: Sender) {
  const user = sender.id ? (await projectUsersByGithubId(tx, projectId, [sender.id])).get(sender.id) : undefined
  return {
    userId: user?.id ?? null,
    notifyAs: user ? { id: user.id, name: user.name } : { id: '', name: `${sender.login} (GitHub)` },
  }
}

function withSource(entries: TaskActivityEntry[], sender: Sender): TaskActivityEntry[] {
  return entries.map((entry) => ({ ...entry, data: { ...entry.data, source: 'github', login: sender.login } }))
}

/** Every field the task API shows of GitHub users (id, login, avatar), in order. */
export function sameGithubUsers(a: GithubUserRef[], b: GithubUserRef[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (user, index) =>
        user.id === b[index]!.id &&
        user.login === b[index]!.login &&
        (user.avatarUrl ?? null) === (b[index]!.avatarUrl ?? null)
    )
  )
}

function githubUsers(issue: GithubIssuePayload): GithubUserRef[] {
  return issueAssignees(issue).map((item) => ({ id: item.id, login: item.login, avatarUrl: item.avatar_url ?? null }))
}

/** `@login` of people who can open the project become mentions; everyone else stays text. */
async function toVeerifyMarkdown(tx: Tx, projectId: string, raw: string): Promise<string> {
  // Veerify's hidden create marker and the via-Veerify line it adds for someone are never part of Veerify's text.
  const unmarked = stripAttemptMarker(raw)
  // A Veerify mention token typed on GitHub is text, not a mention: it could name anyone, or push the text past the
  // mention limit, and either would fail the delivery on every retry.
  const text = escapeMentionTokens(stripViaVeerifyPrefix(unmarked)?.body ?? unmarked)
  const logins = githubMentionLogins(text)
  const found = await projectUsersByLogin(tx, projectId, logins)
  // A text mentions at most MAX_MENTIONS people (`syncTaskMentions` refuses more, which would fail the delivery on
  // every retry): the first ones in the text become mentions, the rest stay `@login` text.
  const users = new Map<string, { id: string; name: string }>()
  const people = new Set<string>()
  for (const login of logins) {
    const person = found.get(login)
    if (!person || (!people.has(person.id) && people.size >= MAX_MENTIONS)) continue
    people.add(person.id)
    users.set(login, person)
  }
  return fromGithubMarkdown(text, (login) => users.get(login) ?? null)
}

interface LinkAccess {
  row: TaskRow
  projectId: string
  /**
   * The link does not sync right now (Tasks off, no reachable connection whose content may be shared, deleted task):
   * deliveries are ignored, so nothing is updated, commented or notified.
   */
  paused: boolean
  /** Paused only because the task was deleted: the link's address may still be kept up to date (broken links). */
  deletedOnly: boolean
  /** The repository syncs GitHub → Veerify only for this project (07C): GitHub wins, nothing is queued for GitHub. */
  oneWay: boolean
  /** The project's connection of the repository (its label mapping, 08B); null when there is none. */
  connectionId: string | null
}

/**
 * Whether this delivery may touch the link: the delivering installation is the link's own, or another installation of
 * the task's workspace through which the repository is connected to the task's project. `null` means never.
 */
async function linkAccess(
  tx: Tx,
  link: TaskGithubIssueRow,
  installation: GithubInstallationRow,
  repo: Pick<Repository, 'id' | 'visibility'>
): Promise<LinkAccess | null> {
  const repoId = repo.id
  const [found] = await tx
    .select({ row: task, organizationId: project.organizationId, settings: project.settings })
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .where(eq(task.id, link.taskId))
  if (!found?.row.projectId || found.organizationId !== installation.organizationId) return null
  const projectId = found.row.projectId
  const connections = await tx
    .select({
      id: githubRepoConnection.id,
      installationRowId: githubRepoConnection.installationRowId,
      accessLostAt: githubRepoConnection.accessLostAt,
      repoVisibility: githubRepoConnection.repoVisibility,
      contentSharedAt: githubRepoConnection.contentSharedAt,
      syncDirection: githubRepoConnection.syncDirection,
      suspendedAt: githubInstallation.suspendedAt,
    })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubRepoConnection.projectId, projectId),
        eq(githubRepoConnection.repoId, repoId),
        eq(githubInstallation.organizationId, installation.organizationId)
      )
    )
    // Shared: a concurrent delivery changing the visibility (or an admin's confirmation) commits first and is seen.
    .for('share', { of: githubRepoConnection })
  const own = link.installationRowId === installation.id
  if (!own && !connections.some((item) => item.installationRowId === installation.id)) return null
  // Synced only through a connection that reaches the repository and may share its content with the project (S1).
  const reachable = connections.some(
    (item) => !item.accessLostAt && !item.suspendedAt && deliverySharesContent(item, repo.visibility)
  )
  const tasksOn = isModuleEnabled(found.settings as Record<string, unknown> | null, 'tasksEnabled')
  const deleted = Boolean(found.row.deletedAt)
  return {
    row: found.row,
    projectId,
    paused: !reachable || !tasksOn || deleted,
    deletedOnly: deleted && reachable && tasksOn,
    // One connection per project and repository: its direction is the link's.
    oneWay: connections.some((item) => !writesToGithub(item)),
    connectionId: connections[0]?.id ?? null,
  }
}

/**
 * An `issues` delivery. Every post it can change is locked first, in one order, right after the issue lock and before
 * the task space (`lockDeliveryPosts`, 07C2); feedback work then runs last, after the task's own changes.
 */
export async function applyIssueEvent(tx: Tx, ctx: DeliveryContext): Promise<void> {
  ctx.feedbackWork = []
  await applyTaskIssueEvent(tx, ctx)
  const issue = parseIssue(ctx.payload.issue)
  const repo = parseRepository(ctx.payload.repository)
  if (!issue || !repo || issue.pull_request || ctx.installation.suspendedAt) return
  // "GitHub issue only" feedback links of this issue: their echo and their open / closed state (the repository and
  // issue locks are held from the task part).
  await applyFeedbackIssueDelivery(tx, ctx, issue, repo)
  for (const work of ctx.feedbackWork) await work()
  ctx.feedbackWork = []
}

async function applyTaskIssueEvent(tx: Tx, ctx: DeliveryContext): Promise<void> {
  ctx.merged = null
  const issue = parseIssue(ctx.payload.issue)
  const repo = parseRepository(ctx.payload.repository)
  if (!issue || !repo || issue.pull_request || ctx.installation.suspendedAt) return

  const changes = (ctx.payload.changes ?? {}) as { new_issue?: unknown; new_repository?: unknown }
  const moved =
    ctx.action === 'transferred'
      ? { issue: parseIssue(changes.new_issue), repo: parseRepository(changes.new_repository) }
      : null
  // One lock order for every delivery: repository metadata rows first, then the issue locks, then the task space.
  // A transfer locks and refreshes its destination here too, before any issue lock.
  const locked = await lockRepositoryConnections(tx, ctx.installation, [
    repo.id,
    ...(moved?.repo ? [moved.repo.id] : []),
  ])
  // Visibility only ever tightens from a delivery, on every connection of the workspace it concerns: the transfer's
  // destination too, whichever installation of the workspace it is connected through.
  publishProjectsAfter(
    ctx,
    await applyDeliveredVisibility(
      tx,
      locked.filter((connection) => connection.repoId === repo.id),
      repo.visibility
    )
  )
  if (moved?.repo) {
    const destination = moved.repo
    publishProjectsAfter(
      ctx,
      await applyDeliveredVisibility(
        tx,
        locked.filter((connection) => connection.repoId === destination.id),
        destination.visibility
      )
    )
  }
  publishProjectsAfter(ctx, await refreshRepositoryName(tx, ctx.installation.id, repo))
  if (moved?.repo) publishProjectsAfter(ctx, await refreshRepositoryName(tx, ctx.installation.id, moved.repo))
  await lockGithubIssues(tx, [
    { repoId: repo.id, number: issue.number },
    ...(moved?.issue && moved.repo ? [{ repoId: moved.repo.id, number: moved.issue.number }] : []),
  ])
  // Every post this delivery can change, in one order, before the task space (07C2).
  await lockDeliveryPosts(tx, issue, repo)

  const sender = parseSender(ctx.payload.sender)
  const found = await findLink(tx, ctx.installation.organizationId, issue.node_id, repo.id, issue.number)
  if (found === 'foreign') return
  let link: TaskGithubIssueRow | null = found
  // The echo of an issue Veerify is creating (07B): its `pending_create` link adopts it instead of an import.
  if (!link && ctx.action !== 'deleted' && ctx.action !== 'transferred') {
    const adopted = await adoptPendingCreate(tx, ctx.installation, issue, repo, ctx.action, {
      after: ctx.after,
      feedbackWork: ctx.feedbackWork ?? [],
    })
    if (adopted === 'held') return
    link = adopted
  }
  if (!link) {
    if (ctx.action === 'closed' || ctx.action === 'deleted' || ctx.action === 'reopened') {
      await markUnlinkedIssue(tx, ctx.action, issue, repo)
    } else if (IMPORT_ACTIONS.has(ctx.action ?? '') && (await mayCreateFromDelivery(tx, issue, repo))) {
      await importIssue(tx, ctx, issue, repo, sender)
    }
    return
  }
  // Found by node id but at another address: the issue moved (keeping its node id) and this is a late delivery
  // from where it was. It neither renames nor breaks the link at its new address.
  if (!atLinkAddress(link, repo, issue)) return

  const access = await linkAccess(tx, link, ctx.installation, repo)
  if (!access || access.paused || link.state === 'pending_create') return
  if (link.state === 'broken') return

  if (ctx.action === 'deleted') {
    await breakLink(tx, ctx, link, access, sender, 'deleted')
    return
  }
  if (ctx.action === 'transferred') {
    await transferLink(tx, ctx, link, access, sender, moved)
    return
  }
  if (!(await deliveryIsCurrent(tx, ctx, link, issue))) return
  await applyIssueState(tx, ctx, { link, access, issue, repo, sender })
}

/**
 * An issue Veerify created (07B): the `pending_create` link of the same repository, made through this workspace, whose
 * create attempt the issue's hidden marker names and whose login wrote it (`create_attempt_id` / `_by`, recorded before
 * the POST), adopts it: the link gets the issue's address and ids, and the delivery then applies to it like to any
 * linked issue. Locked with the issue lock held; the worker's
 * write-back of the create answer takes the same lock and finds the link adopted.
 */
export async function adoptPendingCreate(
  tx: Tx,
  installation: Pick<GithubInstallationRow, 'organizationId'>,
  issue: GithubIssuePayload,
  repo: Pick<Repository, 'id' | 'fullName'>,
  action?: string | null,
  deferred?: { after: AfterCommit[]; feedbackWork: (() => Promise<void>)[] }
): Promise<TaskGithubIssueRow | 'held' | null> {
  const candidates = await tx
    .select({ link: taskGithubIssue })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(taskGithubIssue.state, 'pending_create'),
        eq(taskGithubIssue.repoId, repo.id),
        eq(project.organizationId, installation.organizationId)
      )
    )
    .orderBy(asc(taskGithubIssue.createAttemptAt), asc(taskGithubIssue.id))
    .for('update', { of: taskGithubIssue })
  // Only the attempt that made this issue: its body carries that attempt's marker.
  const marker = attemptMarkerOf(issue.body)
  const pending = marker
    ? candidates.find(({ link }) => link.createAttemptId === marker && writtenByAttempt(issue, link.createAttemptBy))
    : undefined
  if (!pending) return null
  // An edit (the marker may have been added by it) or an issue created before the attempt (or our clock is off): it is
  // neither adopted nor imported here; the create's own answer or its recovery listing decides.
  if (action === 'edited' || !createdAfterAttempt(issue, pending.link.createAttemptAt)) return 'held'
  const labels = labelNames(issue)
  const [adopted] = await tx
    .update(taskGithubIssue)
    .set({
      state: 'linked',
      issueNumber: issue.number,
      issueId: issue.id,
      issueNodeId: issue.node_id,
      repoFullName: repo.fullName,
      // The issue as GitHub made it for what Veerify sent: labels, assignees or a state GitHub dropped or changed
      // differ from the task, so the push that follows sends them again instead of the task taking GitHub's.
      // Created open: a close seen at adoption is then a change on GitHub the delivery applies (task Done, posts
      // completed) instead of a state the task would push back (07C2).
      snapOpen: true,
      snapTypeLabel: typeFromLabels(labels) ?? '',
      snapPriorityLabel: priorityFromLabels(labels) ?? '',
      snapAssigneeIds: sortedIds(issueAssignees(issue).map((item) => item.id)),
      remoteUpdatedAt: null,
      remoteState: null,
      updatedAt: new Date(),
    })
    .where(eq(taskGithubIssue.id, pending.link.id))
    .returning()
  // With the adoption: what GitHub dropped or changed, and the marker in the body, are pushed next.
  if (adopted) await enqueueSyncOp(tx, { kind: 'issue_push', taskId: adopted.taskId })
  // Feedback filed as "Task + GitHub issue" moves to in progress now that its issue exists (07C2).
  if (adopted && deferred) {
    deferred.feedbackWork.push(async () => {
      announceAfter(deferred.after, await feedbackInProgressForTask(tx, adopted.taskId))
    })
  }
  return adopted ?? null
}

/**
 * The issue as the sync worker or the reconcile read it from GitHub (07B), applied like a delivery whose action is
 * `read` (`ctx.payload` carries `issue` and `repository`). Returns the merge it applied, or null when nothing was
 * (paused, broken or unlinked, or older than what a delivery applied meanwhile).
 */
export async function applyIssueRead(tx: Tx, ctx: DeliveryContext): Promise<MergeResult | null> {
  ctx.action = 'read'
  await applyIssueEvent(tx, ctx)
  return ctx.merged ?? null
}

/**
 * A read found the linked issue gone (07B): 410 → `deleted`, 404 → `not_found`, moved elsewhere → `transferred`.
 * Applied only to a link that still syncs through this installation, at the address that was read.
 */
export async function breakLinkAfterRead(
  tx: Tx,
  ctx: DeliveryContext,
  input: { linkId: string; repoId: number; number: number; reason: 'deleted' | 'transferred' | 'not_found' }
): Promise<boolean> {
  await lockRepositoryConnections(tx, ctx.installation, [input.repoId])
  await lockGithubIssues(tx, [{ repoId: input.repoId, number: input.number }])
  const [link] = await tx.select().from(taskGithubIssue).where(eq(taskGithubIssue.id, input.linkId)).for('update')
  if (!link || link.state !== 'linked' || link.repoId !== input.repoId || link.issueNumber !== input.number) {
    return false
  }
  const access = await linkAccess(tx, link, ctx.installation, { id: input.repoId, visibility: null })
  // A deleted task's link breaks too (its close then ends); nothing of the task itself changes.
  if (!access || (access.paused && !access.deletedOnly)) return false
  await breakLink(tx, ctx, link, access, { id: null, login: 'GitHub' }, input.reason)
  return true
}

export function issueStateOf(issue: GithubIssuePayload): GithubIssueState {
  const refs = issueLabelRefs(issue)
  return {
    title: issue.title,
    body: issue.body ?? '',
    state: issue.state,
    stateReason: issue.state_reason ?? null,
    labels: labelNames(issue).sort(),
    // Only when the payload carries every label's id (webhooks and REST do): otherwise unknown, and the names decide.
    ...(refs.every((label) => label.id !== null)
      ? { labelIds: sortedIds(refs.map((label) => label.id as number)) }
      : {}),
    assigneeIds: sortedIds(issueAssignees(issue).map((item) => item.id)),
  }
}

/** Field by field: the stored state comes back from `jsonb`, whose key order is not the one written. */
export function sameIssueState(a: GithubIssueState, b: GithubIssueState): boolean {
  const sameList = <T>(x: T[] | undefined, y: T[] | undefined) =>
    (x ?? []).length === (y ?? []).length && (x ?? []).every((item, index) => item === (y ?? [])[index])
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.state === b.state &&
    (a.stateReason ?? null) === (b.stateReason ?? null) &&
    sameList(a.labels, b.labels) &&
    // Stored before 08B without label ids: the names decide.
    (a.labelIds === undefined || b.labelIds === undefined || sameList(a.labelIds, b.labelIds)) &&
    sameList(a.assigneeIds, b.assigneeIds)
  )
}

/**
 * Whether a delivery is newer than what the link has applied. Older (`updated_at` before the applied one): no. Newer:
 * yes. The same `updated_at` (GitHub's timestamps have one-second resolution): the same content is a redelivery or a
 * twin event, nothing to do; different content is applied only when its `changes.*.from` shows it follows the applied
 * state (an edit of exactly that title / body). Otherwise the order is unknown: the issue is queued to be read from
 * GitHub (07B's worker) and nothing is applied.
 */
async function deliveryIsCurrent(
  tx: Tx,
  ctx: DeliveryContext,
  link: TaskGithubIssueRow,
  issue: GithubIssuePayload
): Promise<boolean> {
  if (ctx.action === 'read' && ctx.readBasedOn) {
    const before = ctx.readBasedOn
    const unchanged =
      (before.remoteUpdatedAt?.getTime() ?? null) === (link.remoteUpdatedAt?.getTime() ?? null) &&
      (before.remoteState === null
        ? link.remoteState === null
        : link.remoteState !== null && sameIssueState(before.remoteState, link.remoteState))
    if (!unchanged) {
      await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
      return false
    }
  }
  if (!link.remoteUpdatedAt) return true
  const at = new Date(issue.updated_at).getTime()
  const applied = link.remoteUpdatedAt.getTime()
  // A read from GitHub is the issue as it is now: as new as what was applied is enough.
  if (ctx.action === 'read') return at >= applied
  if (at !== applied) return at > applied
  const incoming = issueStateOf(issue)
  if (link.remoteState && sameIssueState(link.remoteState, incoming)) return false
  const changes = (ctx.payload.changes ?? {}) as Record<string, { from?: unknown } | undefined>
  const fields = (['title', 'body'] as const).filter((field) => changes[field] && 'from' in changes[field]!)
  const follows =
    ctx.action === 'edited' &&
    link.remoteState !== null &&
    fields.length > 0 &&
    fields.every((field) => changes[field]!.from === link.remoteState![field])
  if (follows) return true
  await enqueueSyncOp(tx, { kind: 'issue_read', taskId: link.taskId })
  return false
}

function markersOfIssue(issue: GithubIssuePayload, repo: Repository) {
  return or(
    eq(githubIssueMarker.issueNodeId, issue.node_id),
    and(eq(githubIssueMarker.repoId, repo.id), eq(githubIssueMarker.issueNumber, issue.number))
  )!
}

/**
 * An unlinked issue was closed, deleted or reopened. GitHub may deliver its `opened` later than this, so the last
 * state is remembered (`github_issue_marker`) for `mayCreateFromDelivery`.
 */
async function markUnlinkedIssue(tx: Tx, action: string, issue: GithubIssuePayload, repo: Repository) {
  const at = new Date(issue.updated_at)
  const closedMarkers = and(markersOfIssue(issue, repo), eq(githubIssueMarker.kind, 'issue_closed'))
  if (action === 'reopened') {
    // Open again since that close: the close no longer stops an import.
    await tx.delete(githubIssueMarker).where(and(closedMarkers, lte(githubIssueMarker.remoteAt, at)))
    return
  }
  if (action === 'closed')
    await tx.delete(githubIssueMarker).where(and(closedMarkers, lt(githubIssueMarker.remoteAt, at)))
  await tx.insert(githubIssueMarker).values({
    id: randomUUID(),
    kind: action === 'deleted' ? 'issue_deleted' : 'issue_closed',
    repoId: repo.id,
    issueNumber: issue.number,
    issueNodeId: issue.node_id,
    remoteAt: at,
  })
}

/**
 * Whether a delivery may still create a task for an unlinked issue: never for a deleted issue or the new address of a
 * transferred issue that kept its task elsewhere, and not when a close
 * newer than (or as new as) this delivery was seen already (a late `opened`). An older close was undone by whatever
 * this newer delivery shows, so it is forgotten.
 */
async function mayCreateFromDelivery(tx: Tx, issue: GithubIssuePayload, repo: Repository): Promise<boolean> {
  const markers = await tx
    .select()
    .from(githubIssueMarker)
    .where(
      and(
        markersOfIssue(issue, repo),
        inArray(githubIssueMarker.kind, ['issue_closed', 'issue_deleted', 'issue_transferred'])
      )
    )
  const at = new Date(issue.updated_at).getTime()
  if (markers.some((marker) => marker.kind !== 'issue_closed')) return false
  if (markers.some((marker) => marker.remoteAt.getTime() >= at)) return false
  if (markers.length) {
    await tx.delete(githubIssueMarker).where(
      inArray(
        githubIssueMarker.id,
        markers.map((marker) => marker.id)
      )
    )
  }
  return true
}

/**
 * A transferred issue keeps its one task, so the address it has no task at is reserved: the new address when the task
 * stayed behind (the destination's `opened`, whose node id may differ, imports nothing), the old address when the task
 * followed (a late delivery from there imports nothing). Tied to the link: it lasts as long as the link does.
 */
async function reserveTransferredIssue(
  tx: Tx,
  sourceLinkId: string,
  issue: Pick<GithubIssuePayload, 'number' | 'node_id' | 'updated_at'>,
  repo: Pick<Repository, 'id'>
) {
  await tx.insert(githubIssueMarker).values({
    id: randomUUID(),
    kind: 'issue_transferred',
    sourceLinkId,
    repoId: repo.id,
    issueNumber: issue.number,
    issueNodeId: issue.node_id,
    remoteAt: new Date(issue.updated_at),
  })
}

async function breakLink(
  tx: Tx,
  ctx: DeliveryContext,
  link: TaskGithubIssueRow,
  access: LinkAccess,
  sender: Sender,
  reason: 'deleted' | 'transferred' | 'not_found',
  to?: string
) {
  const now = new Date()
  await tx
    .update(taskGithubIssue)
    .set({ state: 'broken', brokenReason: reason, updatedAt: now })
    .where(eq(taskGithubIssue.id, link.id))
  const { userId } = await actorFor(tx, access.projectId, sender)
  const entry: TaskActivityEntry | null =
    reason === 'deleted'
      ? { kind: 'github_issue_deleted', data: { issue: issueRef(link.repoFullName, link.issueNumber) } }
      : reason === 'transferred'
        ? {
            kind: 'github_issue_transferred',
            data: { from: issueRef(link.repoFullName, link.issueNumber), to, broken: true },
          }
        : null
  if (entry) await recordTaskActivity(tx, link.taskId, userId, withSource([entry], sender))
  ctx.after.push(() => publishTasksChanged(projectSpace(access.projectId)))
}

/**
 * An issue moved to another repository. The link follows it when the new repository is connected to the task's
 * project through an installation of the same workspace (and no other task has the new issue already); otherwise
 * it breaks. Either way the destination's `opened` finds the issue linked and creates nothing.
 */
async function transferLink(
  tx: Tx,
  ctx: DeliveryContext,
  link: TaskGithubIssueRow,
  access: LinkAccess,
  sender: Sender,
  moved: { issue: GithubIssuePayload | null; repo: Repository | null } | null
) {
  const to = moved?.issue && moved.repo ? issueRef(moved.repo.fullName, moved.issue.number) : undefined
  if (!moved?.issue || !moved.repo) return breakLink(tx, ctx, link, access, sender, 'transferred', to)
  const [target] = await tx
    .select({ installationRowId: githubRepoConnection.installationRowId })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(
      and(
        eq(githubRepoConnection.projectId, access.projectId),
        eq(githubRepoConnection.repoId, moved.repo.id),
        eq(githubInstallation.organizationId, ctx.installation.organizationId),
        isNull(githubRepoConnection.accessLostAt)
      )
    )
    .limit(1)
  const taken = await findLink(
    tx,
    ctx.installation.organizationId,
    moved.issue.node_id,
    moved.repo.id,
    moved.issue.number
  )
  if (!target || taken === 'foreign' || (taken && taken.id !== link.id)) {
    await reserveTransferredIssue(tx, link.id, moved.issue, moved.repo)
    return breakLink(tx, ctx, link, access, sender, 'transferred', to)
  }
  // The issue left its old address with its task: a late delivery from there (whose node id may differ from the new
  // one) must not import it as a second task. The reservation lasts as long as the link.
  await reserveTransferredIssue(
    tx,
    link.id,
    { number: link.issueNumber!, node_id: link.issueNodeId!, updated_at: moved.issue.updated_at },
    { id: link.repoId }
  )
  const now = new Date()
  await tx
    .update(taskGithubIssue)
    .set({
      repoId: moved.repo.id,
      repoFullName: moved.repo.fullName,
      issueNumber: moved.issue.number,
      issueId: moved.issue.id,
      issueNodeId: moved.issue.node_id,
      installationRowId: target.installationRowId,
      updatedAt: now,
    })
    .where(eq(taskGithubIssue.id, link.id))
  const { userId } = await actorFor(tx, access.projectId, sender)
  await recordTaskActivity(
    tx,
    link.taskId,
    userId,
    withSource(
      [{ kind: 'github_issue_transferred', data: { from: issueRef(link.repoFullName, link.issueNumber), to } }],
      sender
    )
  )
  ctx.after.push(() => publishTasksChanged(projectSpace(access.projectId)))
}

/**
 * The merge base, with the values a push is writing right now (07B) counted as agreed where GitHub already shows them:
 * the echo of our own write is then never a change on GitHub, also when a newer Veerify edit was made meanwhile.
 */
function baseWithPushInFlight(link: TaskGithubIssueRow, remote: IssueFields): IssueFields {
  const base = snapshotFields(link)
  for (const [field, value] of pushMarkers(link)) {
    if (showsMarker(field, value, remote)) (base as unknown as Record<string, unknown>)[field] = remote[field]
  }
  return base
}

function pushMarkers(link: TaskGithubIssueRow) {
  return Object.entries(link.pushInFlight ?? {}) as [keyof IssueFields, unknown][]
}

/** Whether the issue shows the value a push marker says is being written. */
function showsMarker(field: keyof IssueFields, value: unknown, remote: IssueFields): boolean {
  const remoteValue = remote[field]
  if (field === 'description') {
    return normalizeGithubText(String(value ?? '')) === normalizeGithubText(String(remoteValue ?? ''))
  }
  return (
    JSON.stringify(field === 'assignees' ? sortedIds((value as number[]) ?? []) : value) === JSON.stringify(remoteValue)
  )
}

/**
 * What is left of a push's marker once GitHub shows `remote`: the merge records the values visible there in the
 * snapshot, so their markers are used up. Kept, one would take a later GitHub edit back to that value for our echo.
 */
function unsettledPushMarker(link: TaskGithubIssueRow, remote: IssueFields): Record<string, unknown> | null {
  const left = pushMarkers(link).filter(([field, value]) => !showsMarker(field, value, remote))
  return left.length ? Object.fromEntries(left) : null
}

/**
 * The label merge base (08B): the mapped snapshot, with labels an `issue_labels` push is adding or removing right now
 * counted as agreed where GitHub already shows the result, so its echo is never a change on GitHub.
 */
/**
 * How long a label push's marker counts (08B): past the longest retry wait, a marker no push renewed is stale (a write
 * that never reached GitHub), and a later change on GitHub is never mistaken for its echo.
 */
const LABEL_MARKER_MS = 30 * 60_000

function liveLabelMarker(link: TaskGithubIssueRow): { add: number[]; remove: number[] } | null {
  const marker = link.labelsInFlight
  if (!marker) return null
  if (marker.at && Date.now() - Date.parse(marker.at) > LABEL_MARKER_MS) return null
  return { add: marker.add ?? [], remove: marker.remove ?? [] }
}

/** What is left of a label push's marker once GitHub shows `remote`: the changes not visible there yet. */
function unsettledLabelMarker(link: TaskGithubIssueRow, remote: number[]) {
  const marker = liveLabelMarker(link)
  if (!marker) return null
  const add = marker.add.filter((id) => !remote.includes(id))
  const remove = marker.remove.filter((id) => remote.includes(id))
  return add.length || remove.length
    ? { add, remove, ...(link.labelsInFlight?.at ? { at: link.labelsInFlight.at } : {}) }
    : null
}

function labelBaseWithPushInFlight(link: TaskGithubIssueRow, remote: number[], map: LabelMap): number[] {
  const base = new Set(mappedSnapshot(link.snapLabels, map))
  const inFlight = liveLabelMarker(link)
  for (const id of inFlight?.add ?? []) if (remote.includes(id) && map.byGithubId.has(id)) base.add(id)
  for (const id of inFlight?.remove ?? []) if (!remote.includes(id)) base.delete(id)
  return sortedIds(base)
}

export function snapshotFields(link: TaskGithubIssueRow): IssueFields {
  return {
    title: link.snapTitle,
    description: link.snapBody,
    open: link.snapOpen,
    type: (link.snapTypeLabel as IssueFields['type']) ?? null,
    priority: (link.snapPriorityLabel as IssueFields['priority']) ?? null,
    assignees: link.snapAssigneeIds,
  }
}

/** The conflicts now open: this merge's, keeping when each field's conflict was first seen. */
function nextConflict(previous: TaskConflict | null, found: ReturnType<typeof mergeIssue>['conflicts']) {
  const fields: TaskConflict['fields'] = {}
  const now = new Date().toISOString()
  for (const [field, values] of Object.entries(found) as [
    keyof TaskConflict['fields'],
    { veerify: unknown; github: unknown },
  ][]) {
    fields[field] = { ...values, detectedAt: previous?.fields[field]?.detectedAt ?? now }
  }
  return Object.keys(fields).length ? { fields } : null
}

/** JSON with object keys sorted: jsonb stores keys in its own order, so plain `JSON.stringify` would differ. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/**
 * "The issue is now this": merges the delivered issue with the task against the snapshot, applies GitHub's changes to
 * the task, records conflicts, and moves the snapshot. Local changes stay for 07B's push.
 */
async function applyIssueState(
  tx: Tx,
  ctx: DeliveryContext,
  input: { link: TaskGithubIssueRow; access: LinkAccess; issue: GithubIssuePayload; repo: Repository; sender: Sender }
) {
  const { link, issue, sender } = input
  const { projectId } = input.access
  const space = projectSpace(projectId)
  await lockTaskSpaces(tx, [space])
  const [existing] = await tx.select().from(task).where(eq(task.id, link.taskId))
  if (!existing || existing.deletedAt || existing.projectId !== projectId) return

  const remote = issueToFields(issue)
  const current = await assigneeIdsOf(tx, existing.id)
  const githubIdOf = await githubIdsOfUsers(tx, current)
  const localIds = current.map((id) => githubIdOf.get(id)).filter((id): id is number => id !== undefined)
  const loginOf = await githubLoginsOfUsers(
    tx,
    parseMentions(existing.description).map((mention) => mention.id)
  )
  const local = taskToIssueFields(existing, localIds, (id) => loginOf.get(id) ?? null)
  const mapped = await projectUsersByGithubId(tx, projectId, remote.assignees)
  const localSet = new Set(localIds)
  const result = mergeIssue(
    local,
    remote,
    // One-way (07C): nothing is being pushed, so a marker left by a stopped push must not hide a GitHub edit.
    input.access.oneWay ? snapshotFields(link) : baseWithPushInFlight(link, remote),
    (id) => mapped.has(id) || localSet.has(id),
    { remoteWins: input.access.oneWay }
  )

  const fields: Partial<typeof task.$inferInsert> = {}
  const apply = result.applyLocal
  if (apply.title !== undefined) fields.title = apply.title
  if (apply.description !== undefined) fields.description = await toVeerifyMarkdown(tx, projectId, apply.description)
  if (apply.type) fields.type = apply.type
  if (apply.priority) fields.priority = apply.priority
  if (apply.open !== undefined) {
    // Closed with any reason → Done; reopened → Todo (Backlog, In progress and Review stay local).
    const status: TaskStatus = apply.open ? 'todo' : 'done'
    fields.status = status
    fields.completedAt = completedAtFor(status, existing)
    fields.position = positionBetween(await lastPosition(tx, space, status), null)
  }
  const conflict = nextConflict(existing.conflict ?? null, result.conflicts)
  const conflictChanged = canonicalJson(conflict) !== canonicalJson(existing.conflict ?? null)
  // Fields newly in conflict: the assignees hear about each once (07B, `task_sync_conflict`).
  const newConflictFields = Object.keys(conflict?.fields ?? {}).filter(
    (field) => !existing.conflict?.fields[field as keyof TaskConflict['fields']]
  )
  ctx.merged = result

  let nextAssignees = current
  if (apply.assignees) {
    const userOfGithubId = new Map<number, string>([
      ...[...githubIdOf.entries()].map(([userId, githubId]) => [githubId, userId] as [number, string]),
      ...[...mapped.entries()].map(([githubId, user]) => [githubId, user.id] as [number, string]),
    ])
    const wanted = apply.assignees.map((id) => userOfGithubId.get(id)).filter((id): id is string => Boolean(id))
    // Assignees without a GitHub account are not part of the sync: they stay.
    nextAssignees = [...new Set([...current.filter((id) => !githubIdOf.has(id)), ...wanted])]
  }
  const added = nextAssignees.filter((id) => !current.includes(id))
  const removed = current.filter((id) => !nextAssignees.includes(id))

  const now = new Date()
  const { userId: actorUserId, notifyAs } = await actorFor(tx, projectId, sender)
  let updated = existing
  if (Object.keys(fields).length || conflictChanged || added.length || removed.length) {
    ;[updated] = await tx
      .update(task)
      .set({ ...fields, ...(conflictChanged ? { conflict } : {}), updatedAt: now })
      .where(eq(task.id, existing.id))
      .returning()
  }
  if (removed.length) {
    await tx
      .delete(taskAssignee)
      .where(and(eq(taskAssignee.taskId, existing.id), inArray(taskAssignee.userId, removed)))
  }
  if (added.length) {
    await tx
      .insert(taskAssignee)
      .values(added.map((userId) => ({ taskId: existing.id, userId })))
      .onConflictDoNothing()
    await addTaskFollowers(tx, existing.id, added)
  }
  await recordTaskActivity(
    tx,
    existing.id,
    actorUserId,
    withSource(diffTaskActivity(snapshotOf(existing, current), snapshotOf(updated!, nextAssignees)), sender)
  )
  let mentioned: string[] = []
  if (fields.description !== undefined) {
    mentioned = await syncTaskMentions(tx, {
      projectId,
      taskId: existing.id,
      commentId: null,
      body: fields.description,
      previousBody: existing.description,
    })
  }
  const statusChanged = updated!.status !== existing.status
  if (statusChanged && updated!.status === 'done') await startNextOccurrence(tx, space, updated!, actorUserId)

  // Mapped labels (08B): merged as a set, never a conflict; the task's unmapped labels stay.
  // A mapped label the issue (or the event's own `label`) shows under a reserved name is suspended, and counts as
  // unmapped for this merge (the task keeps its label); see `mapForIssue`.
  const labelMap = input.access.connectionId
    ? await mapForIssue(
        tx,
        {
          connectionId: input.access.connectionId,
          repoId: input.repo.id,
          organizationId: ctx.installation.organizationId,
        },
        issue,
        ctx.payload.label
      )
    : EMPTY_LABEL_MAP
  // Snapshot entries of this connection's suspended mappings stay as they were: confirmed again, the mapping merges
  // against them instead of starting over. Every other entry not mapped here goes (an issue transferred from another
  // repository brings that repository's labels).
  const suspendedIds = input.access.connectionId
    ? await suspendedLabelIds(tx, input.access.connectionId)
    : new Set<number>()
  const unmappedSnapshot = link.snapLabels.filter((id) => !labelMap.byGithubId.has(id) && suspendedIds.has(id))
  let labelSnapshot: number[] = unmappedSnapshot
  let labelPush = false
  let labelsChanged = false
  // The marker's changes GitHub now shows are settled (this is their echo, or someone made the same change).
  const labelMarker = link.labelsInFlight ? unsettledLabelMarker(link, mappedIssueLabelIds(issue, labelMap)) : null
  if (labelMap.rows.length) {
    const remoteLabels = mappedIssueLabelIds(issue, labelMap)
    const localLabels = await mappedTaskLabelIds(tx, existing.id, labelMap)
    const labelBase = input.access.oneWay
      ? mappedSnapshot(link.snapLabels, labelMap)
      : labelBaseWithPushInFlight(link, remoteLabels, labelMap)
    // One-way repositories merge labels the same way (as assignees): nothing is pushed, but a Tasks label that was
    // never on GitHub (one just mapped) stays on the task instead of being taken off.
    const labels = mergeLabels(localLabels, remoteLabels, labelBase)
    let skipped: number[] = []
    if (labels.applyLocal) {
      const applied = await applyMappedLabels(
        tx,
        projectId,
        existing.id,
        { merged: labels.merged, current: localLabels },
        labelMap,
        actorUserId,
        { source: 'github', login: sender.login }
      )
      labelsChanged = applied.changed
      skipped = applied.skipped
    }
    // Labels the task had no room for stay out of the snapshot: never removed from GitHub, tried again next time.
    labelSnapshot = sortedIds([...unmappedSnapshot, ...labels.snapshot.filter((id) => !skipped.includes(id))])
    labelPush = labels.push
    ctx.labelMerge = {
      // Labels skipped for the task's cap are on GitHub and in `merged`: never removed there.
      merged: labels.merged,
      remote: remoteLabels,
      connectionId: input.access.connectionId!,
      mapping: new Map(
        labelMap.rows.map((row) => [row.githubLabelId, { taskLabelId: row.taskLabelId, nodeId: row.githubLabelNodeId }])
      ),
    }
  }

  await tx
    .update(taskGithubIssue)
    .set({
      snapLabels: labelSnapshot,
      labelsInFlight: labelMarker,
      pushInFlight: unsettledPushMarker(link, remote),
      snapTitle: result.snapshot.title,
      snapBody: result.snapshot.description,
      snapOpen: result.snapshot.open,
      snapStateReason: issue.state_reason ?? null,
      snapAssigneeIds: result.snapshot.assignees,
      snapTypeLabel: result.snapshot.type,
      snapPriorityLabel: result.snapshot.priority,
      githubAssignees: githubUsers(issue),
      remoteUpdatedAt: new Date(issue.updated_at),
      remoteState: issueStateOf(issue),
      syncedAt: now,
      ...(link.installationRowId === ctx.installation.id || !link.installationRowId
        ? { repoFullName: input.repo.fullName }
        : {}),
      ...(link.installationRowId ? {} : { installationRowId: ctx.installation.id }),
      updatedAt: now,
    })
    .where(eq(taskGithubIssue.id, link.id))

  // Veerify-side changes the merge left to push (made while the link was paused, before 07B, or racing this
  // delivery) go out with the worker; it reads the issue again first.
  const pushPending = Object.keys(result.push).some(
    (field) => !(field in result.conflicts) && result.push[field as keyof IssueFields] !== undefined
  )
  // A one-way repository (07C) takes nothing from Veerify: what differs stays on the Veerify side.
  if (pushPending && !ctx.noPushQueue && !input.access.oneWay) {
    await enqueueSyncOp(tx, { kind: 'issue_push', taskId: existing.id })
  }
  // Mapped labels left to add or remove on GitHub go out as their own op (08B).
  if (labelPush && !ctx.noLabelQueue && !input.access.oneWay) {
    // Never sooner than a push already waiting for its backoff (an echo of its own half-done write must not retry it).
    await enqueueSyncOp(tx, { kind: 'issue_labels', taskId: existing.id, keepDue: true })
  }
  const conflictAssignees = newConflictFields.length ? nextAssignees : []

  // What the task API shows of the issue changed (GitHub-only assignees, the "Unassigned on GitHub" badge), even
  // when the task row did not: open boards and task pages refetch either way.
  const newGithubAssignees = githubUsers(issue)
  const githubStateChanged =
    !sameGithubUsers(link.githubAssignees, newGithubAssignees) || link.repoFullName !== input.repo.fullName
  const changedTask = updated !== existing || githubStateChanged || labelsChanged
  const key = formatTaskKey((await spaceInfo(space, tx))?.key ?? '', existing.number)
  const ref = { id: existing.id, key, title: updated!.title }
  // Closed on GitHub since the last state applied (open in the snapshot, closed now), also when the task was already
  // Done here and the merge just converged. An echo of a close Veerify pushed (07B) finds the snapshot closed already.
  const closedOnGithub = link.snapOpen && !remote.open
  // An issue closed on GitHub completes the feedback linked to its task, always (07 decision 2): written with the
  // delivery, announced after it commits.
  const feedbackChanges = closedOnGithub
    ? await completeFeedbackForGithubClose(tx, projectId, existing.id, issue.state_reason)
    : []
  ctx.after.push(async () => {
    if (changedTask) await publishTasksChanged(space)
    const notifyAdded = added.filter((id) => !ctx.quietAssigneeIds?.includes(id))
    if (notifyAdded.length) {
      await notifyTaskAssigned({ task: ref, projectId, assigneeIds: notifyAdded, actor: notifyAs })
    }
    if (mentioned.length) {
      await notifyTaskMentioned({
        task: ref,
        projectId,
        userIds: mentioned,
        actor: notifyAs,
        excerpt: updated!.description,
      })
    }
    const follow = { task: ref, projectId, actor: notifyAs, exclude: [...added, ...mentioned] }
    if (statusChanged) {
      await notifyTaskFollowers({
        ...follow,
        event: { kind: 'status', statusLabel: TASK_STATUS_LABELS[updated!.status as TaskStatus] },
      })
    }
    if (added.length || removed.length) await notifyTaskFollowers({ ...follow, event: { kind: 'assignees' } })
    if (conflictAssignees.length) {
      await notifySyncConflict({ task: ref, projectId, userIds: conflictAssignees, fields: newConflictFields })
    }
    for (const change of feedbackChanges) {
      try {
        await announceFeedbackStatusChange(change.before, change.updated, notifyAs)
      } catch (error) {
        logger.error('Failed to announce feedback completed from GitHub', {
          feedbackId: change.updated.id,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      }
    }
  })
}

const CONFLICT_FIELD_LABELS: Record<string, string> = {
  title: 'title',
  description: 'description',
  assignees: 'assignees',
  type: 'type',
  priority: 'priority',
  open: 'open / closed state',
}

/** Tells the task's assignees that fields changed on both sides and wait for a choice. Never throws. */
async function notifySyncConflict(input: {
  task: { id: string; key: string; title: string }
  projectId: string
  userIds: string[]
  fields: string[]
}) {
  const names = input.fields.map((field) => CONFLICT_FIELD_LABELS[field] ?? field).join(', ')
  for (const userId of new Set(input.userIds)) {
    try {
      await notifyUser(userId, {
        type: 'task_sync_conflict',
        title: `${input.task.key} changed in Veerify and on GitHub`,
        body: `Choose which ${names} to keep`,
        link: `/tasks/${input.task.key}`,
        projectId: input.projectId,
      })
    } catch (error) {
      logger.error('Failed to notify about a GitHub sync conflict', {
        userId,
        errorName: error instanceof Error ? error.name : typeof error,
      })
    }
  }
}

/**
 * An unlinked issue: it becomes a task in Backlog when it routes to a project whose connection imports automatically
 * (`auto_import` true, not unanswered), it is open, and (scope `assigned`, the default) at least one assignee is someone
 * who can open that project. Scope `all` imports it unassigned too, with the assignees who can open the project.
 */
async function importIssue(tx: Tx, ctx: DeliveryContext, issue: GithubIssuePayload, repo: Repository, sender: Sender) {
  if (issue.state === 'closed') return
  const route = await resolveIssueProject(ctx.installation.installationId, repo.id, labelNames(issue), tx)
  if (!route.connection) return
  const [connection] = await tx
    .select({
      autoImport: githubRepoConnection.autoImport,
      autoImportScope: githubRepoConnection.autoImportScope,
      repoVisibility: githubRepoConnection.repoVisibility,
      contentSharedAt: githubRepoConnection.contentSharedAt,
      defaultType: githubRepoConnection.defaultType,
      defaultPriority: githubRepoConnection.defaultPriority,
      syncDirection: githubRepoConnection.syncDirection,
      organizationId: project.organizationId,
      name: project.name,
    })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(eq(githubRepoConnection.id, route.connection.id))
    .for('share', { of: githubRepoConnection })
  if (connection?.autoImport !== true || connection.organizationId !== ctx.installation.organizationId) return
  // A private or internal repository's issues reach the project only after an admin confirmed sharing them (S1).
  if (!deliverySharesContent(connection, repo.visibility)) return
  const projectId = route.connection.projectId
  const mapped = await projectUsersByGithubId(tx, projectId, issueToFields(issue).assignees)
  if (!mapped.size && autoImportScopeOf(connection) !== 'all') return
  const { userId: creatorId, notifyAs } = await actorFor(tx, projectId, sender)
  await createTaskFromIssue(tx, ctx, {
    issue,
    repo,
    projectId,
    connection,
    creatorId,
    notifyAs,
    sender,
    assigneeIds: [...new Set([...mapped.values()].map((user) => user.id))],
  })
}

/** Project access for `userId`, with the project, workspace membership and project membership rows locked `for share`. */
export async function lockProjectAccess(tx: Tx, projectId: string, userId: string): Promise<boolean> {
  const [proj] = await tx.select().from(project).where(eq(project.id, projectId)).for('share')
  if (!proj) return false
  await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, proj.organizationId), eq(member.userId, userId)))
    .for('share')
  await tx
    .select({ id: projectMember.id })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)))
    .for('share')
  return (await resolveProjectRole(proj, userId, tx)) !== null
}

export type PickedImportOutcome =
  | { outcome: 'imported'; taskId: string; key: string }
  | { outcome: 'already_linked'; taskId: string | null }
  | { outcome: 'routed_elsewhere' | 'closed' | 'not_found' | 'not_syncing' | 'no_access' }

/**
 * The pick-and-import page (07C): a project member imports an issue they picked. `ctx.payload` carries the issue and
 * the repository as just read from GitHub with the installation token (`applyAsInstallation`), so the same locks and
 * checks as a delivery apply: the repository lock, the connections, the issue lock, then the link (one task per issue,
 * also against a webhook importing it at the same moment) and the reservations of transferred issues. Unlike
 * auto-import an unassigned or unrouted issue is imported; an issue the routing sends to another project is not. The
 * person importing creates the task.
 */
export async function importPickedIssue(
  tx: Tx,
  ctx: DeliveryContext,
  input: {
    projectId: string
    connectionId: string
    user: { id: string; name: string; githubId: number | null; githubLogin: string | null }
  }
): Promise<PickedImportOutcome> {
  const issue = parseIssue(ctx.payload.issue)
  const repo = parseRepository(ctx.payload.repository)
  if (!issue || !repo || issue.pull_request) return { outcome: 'not_found' }
  if (ctx.installation.suspendedAt) return { outcome: 'not_syncing' }
  // The caller may have lost the project while GitHub was read: nothing is looked up or created for them then. The
  // rows that decide it are locked (`for share`) after the repository and installation locks and before the connection
  // rows, as settings writes do (a project delete locks the project, then cascades to its connections).
  if (!(await lockProjectAccess(tx, input.projectId, input.user.id))) return { outcome: 'no_access' }
  const locked = await lockRepositoryConnections(tx, ctx.installation, [repo.id])
  publishProjectsAfter(
    ctx,
    await applyDeliveredVisibility(
      tx,
      locked.filter((connection) => connection.repoId === repo.id),
      repo.visibility
    )
  )
  publishProjectsAfter(ctx, await refreshRepositoryName(tx, ctx.installation.id, repo))
  // The requested connection still exists, reaches the repository and may share its content, before anything is
  // looked up, adopted or created through it.
  const [connection] = await tx
    .select({
      projectId: githubRepoConnection.projectId,
      installationRowId: githubRepoConnection.installationRowId,
      accessLostAt: githubRepoConnection.accessLostAt,
      repoVisibility: githubRepoConnection.repoVisibility,
      contentSharedAt: githubRepoConnection.contentSharedAt,
      defaultType: githubRepoConnection.defaultType,
      defaultPriority: githubRepoConnection.defaultPriority,
      syncDirection: githubRepoConnection.syncDirection,
      organizationId: project.organizationId,
      name: project.name,
      settings: project.settings,
    })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(eq(githubRepoConnection.id, input.connectionId))
    .for('share', { of: githubRepoConnection })
  if (
    !connection ||
    connection.projectId !== input.projectId ||
    connection.installationRowId !== ctx.installation.id ||
    connection.organizationId !== ctx.installation.organizationId ||
    connection.accessLostAt ||
    !isModuleEnabled(connection.settings as Record<string, unknown> | null, 'tasksEnabled') ||
    // Private or internal content reaches the project only after an admin confirmed sharing it (S1).
    !deliverySharesContent(connection, repo.visibility)
  ) {
    return { outcome: 'not_syncing' }
  }
  await lockGithubIssues(tx, [{ repoId: repo.id, number: issue.number }])
  const found = await findLink(tx, ctx.installation.organizationId, issue.node_id, repo.id, issue.number)
  if (found === 'foreign') return { outcome: 'already_linked', taskId: null }
  if (found) return { outcome: 'already_linked', taskId: found.taskId }
  // An issue Veerify is creating right now (07B) is its task's already.
  const feedbackWork: (() => Promise<void>)[] = []
  const adopted = await adoptPendingCreate(tx, ctx.installation, issue, repo, 'read', {
    after: ctx.after,
    feedbackWork,
  })
  for (const work of feedbackWork) await work()
  if (adopted === 'held') return { outcome: 'already_linked', taskId: null }
  if (adopted) return { outcome: 'already_linked', taskId: adopted.taskId }
  if (issue.state === 'closed') return { outcome: 'closed' }
  // A transferred issue whose task stayed elsewhere, or a close seen after this read.
  if (!(await mayCreateFromDelivery(tx, issue, repo))) return { outcome: 'already_linked', taskId: null }

  const route = await resolveIssueProject(ctx.installation.installationId, repo.id, labelNames(issue), tx)
  if (route.connection && route.connection.projectId !== input.projectId) return { outcome: 'routed_elsewhere' }
  const mapped = await projectUsersByGithubId(tx, input.projectId, issueToFields(issue).assignees)
  const created = await createTaskFromIssue(tx, ctx, {
    issue,
    repo,
    projectId: input.projectId,
    connection,
    creatorId: input.user.id,
    notifyAs: { id: input.user.id, name: input.user.name },
    sender: { id: input.user.githubId, login: input.user.githubLogin ?? input.user.name },
    assigneeIds: [...new Set([...mapped.values()].map((user) => user.id))],
  })
  return { outcome: 'imported', taskId: created.id, key: created.key }
}

/**
 * Creates the task for an unlinked issue and links it (auto-import, and the pick-and-import page, 07C): Backlog, the
 * issue's title and description, type and priority from its labels (else the connection's defaults, which the snapshot
 * takes too, so nothing is pushed for them), the given assignees; `comments_read` queued for its comments. Feedback
 * posts whose "issue only" link points at the issue are linked to the new task (07C2). The caller holds the repository,
 * connection and issue locks and checked that no task has the issue.
 */
export async function createTaskFromIssue(
  tx: Tx,
  ctx: DeliveryContext,
  input: {
    issue: GithubIssuePayload
    repo: Pick<Repository, 'id' | 'fullName'>
    projectId: string
    connection: {
      organizationId: string
      name: string
      defaultType: string | null
      defaultPriority: string | null
      syncDirection: string
    }
    creatorId: string | null
    notifyAs: { id: string; name: string }
    sender: Sender
    assigneeIds: string[]
  }
): Promise<{ id: string; key: string }> {
  const { issue, repo, projectId, connection, creatorId, notifyAs, sender, assigneeIds } = input
  const remote = issueToFields(issue)
  // The task space lock before the settings insert (first use of the project), as a move into the project takes them:
  // the other order could deadlock with a move creating the same settings row.
  const space = projectSpace(projectId)
  await lockTaskSpaces(tx, [space])
  const settings = await ensureTaskSettings(
    { id: projectId, organizationId: connection.organizationId, name: connection.name },
    tx
  )
  const defaults = importDefaultsOf(connection)
  const type = remote.type ?? defaults.type
  // GitHub has no "none" label: an issue without a `priority:*` label reads as none. The default priority is the
  // task's own (the snapshot keeps GitHub's none), so a two-way sync adds its label to the issue.
  const labelled = hasPriorityLabel(labelNames(issue))
  const priority = labelled ? (remote.priority ?? defaults.priority) : defaults.priority
  const snapPriority = labelled ? priority : (remote.priority ?? priority)
  const description = await toVeerifyMarkdown(tx, projectId, remote.description)
  const now = new Date()
  const [row] = await tx
    .insert(task)
    .values({
      id: randomUUID(),
      projectId,
      number: await allocateTaskNumber(tx, projectId),
      type,
      status: 'backlog',
      priority,
      title: issue.title,
      description,
      position: positionBetween(await lastPosition(tx, space, 'backlog'), null),
      createdByUserId: creatorId,
    })
    .returning()
  if (assigneeIds.length) {
    await tx.insert(taskAssignee).values(assigneeIds.map((userId) => ({ taskId: row!.id, userId })))
  }
  // The issue's mapped labels (08B), up to the per-task cap; the snapshot is what the task got.
  const [importConnection] = await tx
    .select({ id: githubRepoConnection.id })
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repo.id)))
  const importMap = importConnection
    ? await mapForIssue(
        tx,
        { connectionId: importConnection.id, repoId: repo.id, organizationId: input.connection.organizationId },
        issue
      )
    : EMPTY_LABEL_MAP
  const importedLabels = mappedIssueLabelIds(issue, importMap).slice(0, LABELS_PER_TASK)
  if (importedLabels.length) {
    await tx
      .insert(taskLabelAssignment)
      .values(importedLabels.map((id) => ({ taskId: row!.id, labelId: importMap.byGithubId.get(id)!.taskLabelId })))
      .onConflictDoNothing()
  }
  await addTaskFollowers(tx, row!.id, [creatorId, ...assigneeIds])
  const ref = issueRef(repo.fullName, issue.number)
  await recordTaskActivity(tx, row!.id, creatorId, withSource([{ kind: 'created', data: { issue: ref } }], sender))
  const mentioned = description
    ? await syncTaskMentions(tx, { projectId, taskId: row!.id, commentId: null, body: description })
    : []
  await tx.insert(taskGithubIssue).values({
    id: randomUUID(),
    taskId: row!.id,
    installationRowId: ctx.installation.id,
    repoId: repo.id,
    repoFullName: repo.fullName,
    issueNumber: issue.number,
    issueId: issue.id,
    issueNodeId: issue.node_id,
    state: 'linked',
    snapTitle: remote.title,
    snapBody: remote.description,
    snapOpen: true,
    snapStateReason: issue.state_reason ?? null,
    snapAssigneeIds: remote.assignees,
    // No (or several) type labels: the task's value counts as agreed, so nothing is pushed for it. Priority: what
    // GitHub says (none without a label), so a default priority is pushed as its label.
    snapTypeLabel: type,
    snapPriorityLabel: snapPriority,
    githubAssignees: githubUsers(issue),
    remoteUpdatedAt: new Date(issue.updated_at),
    remoteState: issueStateOf(issue),
    syncedAt: now,
    snapLabels: importedLabels,
  })
  // Posts filed "GitHub issue only" with this issue (07C2) are linked to its task too.
  await linkFeedbackToImportedTask(tx, {
    taskId: row!.id,
    projectId,
    issue,
    repoId: repo.id,
    creatorId,
  })
  // Its existing comments are read by 07B's worker (no GitHub calls while handling a delivery).
  await tx
    .insert(githubSyncOp)
    .values({ id: randomUUID(), kind: 'comments_read', taskId: row!.id })
    .onConflictDoNothing()
  // A default priority GitHub does not show yet is sent as its label (two-way only); nothing else would queue it.
  if (priority !== snapPriority && writesToGithub(connection)) {
    await enqueueSyncOp(tx, { kind: 'issue_push', taskId: row!.id })
  }

  const key = formatTaskKey(settings.key, row!.number)
  const taskRef = { id: row!.id, key, title: row!.title }
  ctx.after.push(async () => {
    await publishTasksChanged(space)
    for (const userId of assigneeIds) {
      if (userId === notifyAs.id) continue
      try {
        await notifyUser(userId, {
          type: 'task_imported',
          title: `${ref} assigned to you is now ${key}`,
          body: row!.title,
          link: `/tasks/${key}`,
          projectId,
          actorUserId: notifyAs.id || undefined,
          actorName: notifyAs.name,
        })
      } catch (error) {
        // The name only: a database error's message carries the issue's content.
        logger.error('Failed to notify about an imported issue', {
          userId,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      }
    }
    if (mentioned.length) {
      await notifyTaskMentioned({ task: taskRef, projectId, userIds: mentioned, actor: notifyAs, excerpt: description })
    }
  })
  return { id: row!.id, key }
}

interface GithubCommentPayload {
  id: number
  body?: string | null
  user?: { id?: unknown; login?: unknown; avatar_url?: unknown } | null
  created_at: string
  updated_at: string
}

function parseComment(value: unknown): GithubCommentPayload | null {
  const comment = value as Partial<GithubCommentPayload> | null | undefined
  if (!comment || typeof comment !== 'object' || !safeId(comment.id)) return null
  for (const at of [comment.created_at, comment.updated_at]) {
    if (typeof at !== 'string' || Number.isNaN(new Date(at).getTime())) return null
  }
  return comment as GithubCommentPayload
}

/**
 * An `issue_comment` delivery on a linked, syncing issue: created → a task comment (never internal), unless it is the
 * echo of one Veerify posted (the `pending` comment link whose attempt marker it carries, written by that attempt's
 * login, adopts it); edited → the newer
 * side wins; deleted → the task comment is soft-deleted. Comments on pull requests and unlinked issues are ignored.
 */
export async function applyCommentEvent(tx: Tx, ctx: DeliveryContext): Promise<void> {
  const issue = parseIssue(ctx.payload.issue)
  const repo = parseRepository(ctx.payload.repository)
  const comment = parseComment(ctx.payload.comment)
  if (!issue || !repo || !comment || issue.pull_request || ctx.installation.suspendedAt) return
  const locked = await lockRepositoryConnections(tx, ctx.installation, [repo.id])
  publishProjectsAfter(ctx, await applyDeliveredVisibility(tx, locked, repo.visibility))
  publishProjectsAfter(ctx, await refreshRepositoryName(tx, ctx.installation.id, repo))
  await lockGithubIssues(tx, [{ repoId: repo.id, number: issue.number }])
  const link = await findLink(tx, ctx.installation.organizationId, issue.node_id, repo.id, issue.number)
  if (link === 'foreign') return
  if (!link) {
    // The issue may become a task later, and the comments then read with it: remember the delete meanwhile.
    if (ctx.action === 'deleted') await markDeletedComment(tx, issue, repo, comment)
    return
  }
  if (link.state !== 'linked' || !atLinkAddress(link, repo, issue)) return
  const access = await linkAccess(tx, link, ctx.installation, repo)
  if (!access || access.paused) return
  const { projectId } = access
  const space = projectSpace(projectId)
  await lockTaskSpaces(tx, [space])
  const [live] = await tx
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.id, link.taskId), eq(task.projectId, projectId), isNull(task.deletedAt)))
  if (!live) return

  const sender = parseSender(ctx.payload.sender)
  const [synced] = await tx
    .select({ link: taskGithubComment, comment: taskComment })
    .from(taskGithubComment)
    .innerJoin(taskComment, eq(taskComment.id, taskGithubComment.taskCommentId))
    .where(eq(taskGithubComment.githubCommentId, comment.id))
    .for('update')
  if (synced && synced.link.issueLinkId !== link.id) return

  if (ctx.action === 'deleted') {
    if (!synced) {
      // Deleted before its `created` reached Veerify: remember it, so the late `created` makes nothing.
      await markDeletedComment(tx, issue, repo, comment)
      return
    }
    if (synced.link.state === 'deleted') return
    if (synced.link.state === 'deleting') {
      // Veerify deleted its mirror (the comment became internal or was deleted here): the task comment stays as it is.
      await tx
        .update(taskGithubComment)
        .set({ state: 'deleted', updatedAt: new Date() })
        .where(eq(taskGithubComment.taskCommentId, synced.comment.id))
      return
    }
    if (synced.comment.internal) {
      // Made internal in Veerify: only its copy on GitHub went away.
      await tx
        .update(taskGithubComment)
        .set({ state: 'deleted', updatedAt: new Date() })
        .where(eq(taskGithubComment.taskCommentId, synced.comment.id))
      return
    }
    await deleteSyncedComment(tx, ctx, { synced, sender, projectId })
    return
  }
  if (ctx.action !== 'created' && ctx.action !== 'edited') return
  if (synced) {
    await editSyncedComment(tx, ctx, { synced, comment, projectId })
    return
  }
  const [deletedEarlier] = await tx
    .select({ id: githubIssueMarker.id })
    .from(githubIssueMarker)
    .where(and(eq(githubIssueMarker.kind, 'comment_deleted'), eq(githubIssueMarker.githubCommentId, comment.id)))
    .limit(1)
  if (deletedEarlier) return
  // Ours only when it carries the marker of an attempt of this issue's comments still waiting for its answer: pending,
  // or hidden (`deleting`) while it was being posted.
  const marker = attemptMarkerOf(comment.body)
  const [pending] = marker
    ? await tx
        .select({
          taskCommentId: taskGithubComment.taskCommentId,
          state: taskGithubComment.state,
          postAttemptBy: taskGithubComment.postAttemptBy,
          postAttemptAt: taskGithubComment.postAttemptAt,
        })
        .from(taskGithubComment)
        .where(
          and(
            eq(taskGithubComment.issueLinkId, link.id),
            inArray(taskGithubComment.state, ['pending', 'deleting']),
            isNull(taskGithubComment.githubCommentId),
            eq(taskGithubComment.postAttemptId, marker)
          )
        )
        .for('update')
    : []
  // ... and only when whom that attempt posted as wrote it (the marker alone is readable by anyone). An edit (the marker
  // may have been added by it) or a comment created before the attempt (or our clock is off) is neither adopted nor
  // copied here: the post's own answer or its recovery listing decides.
  if (pending && writtenByAttempt(comment, pending.postAttemptBy)) {
    if (ctx.action === 'edited' || !createdAfterAttempt(comment, pending.postAttemptAt)) return
    // Ours, posted by 07B's worker: link it, create nothing and tell no one. One hidden meanwhile stays `deleting`, and
    // its delete is queued, so the copy goes from GitHub again.
    const hidden = pending.state === 'deleting'
    await tx
      .update(taskGithubComment)
      .set({
        githubCommentId: comment.id,
        state: hidden ? 'deleting' : 'linked',
        remoteUpdatedAt: new Date(comment.updated_at),
        updatedAt: new Date(),
      })
      .where(eq(taskGithubComment.taskCommentId, pending.taskCommentId))
    if (hidden) {
      await enqueueSyncOp(tx, {
        kind: 'comment_delete',
        taskId: link.taskId,
        taskCommentId: pending.taskCommentId,
      })
    }
    return
  }
  await createSyncedComment(tx, ctx, { link, comment, projectId })
}

/** A comment deleted on GitHub before Veerify saw it (kept as long as deliveries, like the other markers). */
async function markDeletedComment(tx: Tx, issue: GithubIssuePayload, repo: Repository, comment: GithubCommentPayload) {
  await tx.insert(githubIssueMarker).values({
    id: randomUUID(),
    kind: 'comment_deleted',
    repoId: repo.id,
    issueNumber: issue.number,
    issueNodeId: issue.node_id,
    githubCommentId: comment.id,
    remoteAt: new Date(comment.updated_at),
  })
}

function commentAuthor(comment: GithubCommentPayload): Sender & { avatarUrl: string | null } {
  return {
    ...parseSender(comment.user),
    avatarUrl: typeof comment.user?.avatar_url === 'string' ? comment.user.avatar_url : null,
  }
}

async function taskRefOf(tx: Tx, projectId: string, taskId: string) {
  const [row] = await tx.select({ number: task.number, title: task.title }).from(task).where(eq(task.id, taskId))
  const key = formatTaskKey((await spaceInfo(projectSpace(projectId), tx))?.key ?? '', row?.number ?? 0)
  return { id: taskId, key, title: row?.title ?? '' }
}

async function createSyncedComment(
  tx: Tx,
  ctx: DeliveryContext,
  input: { link: TaskGithubIssueRow; comment: GithubCommentPayload; projectId: string }
) {
  const { link, comment, projectId } = input
  const author = commentAuthor(comment)
  const { userId, notifyAs } = await actorFor(tx, projectId, author)
  const body = await toVeerifyMarkdown(tx, projectId, comment.body ?? '')
  const [row] = await tx
    .insert(taskComment)
    .values({
      id: randomUUID(),
      taskId: link.taskId,
      authorUserId: userId,
      githubAuthor: { login: author.login, avatarUrl: author.avatarUrl },
      body,
      internal: false,
      createdAt: new Date(comment.created_at),
      updatedAt: new Date(comment.updated_at),
    })
    .returning()
  await tx.insert(taskGithubComment).values({
    taskCommentId: row!.id,
    issueLinkId: link.id,
    githubCommentId: comment.id,
    state: 'linked',
    snapBody: comment.body ?? '',
    remoteUpdatedAt: new Date(comment.updated_at),
  })
  const mentioned = await syncTaskMentions(tx, { projectId, taskId: link.taskId, commentId: row!.id, body })
  const ref = await taskRefOf(tx, projectId, link.taskId)
  // Comments the issue had before it became a task (read with it, 07B) are history: nobody is notified of them.
  const history = Boolean(ctx.readingComments) && new Date(comment.created_at).getTime() < link.createdAt.getTime()
  ctx.after.push(async () => {
    await publishTasksChanged(projectSpace(projectId))
    if (history) return
    if (mentioned.length) {
      await notifyTaskMentioned({ task: ref, projectId, userIds: mentioned, actor: notifyAs, excerpt: body })
    }
    await notifyTaskFollowers({
      task: ref,
      projectId,
      actor: notifyAs,
      event: { kind: 'comment', body },
      exclude: mentioned,
    })
  })
}

type SyncedComment = { link: typeof taskGithubComment.$inferSelect; comment: typeof taskComment.$inferSelect }

async function editSyncedComment(
  tx: Tx,
  ctx: DeliveryContext,
  input: { synced: SyncedComment; comment: GithubCommentPayload; projectId: string }
) {
  const { synced, comment, projectId } = input
  // A delete wins over an edit racing it; internal comments are not synced.
  if (
    synced.link.state === 'deleted' ||
    synced.link.state === 'deleting' ||
    synced.comment.deletedAt ||
    synced.comment.internal
  ) {
    return
  }
  const remoteAt = new Date(comment.updated_at)
  if (synced.link.remoteUpdatedAt && remoteAt.getTime() < synced.link.remoteUpdatedAt.getTime()) return
  if (synced.link.remoteUpdatedAt?.getTime() === remoteAt.getTime()) {
    // The same second as the applied edit: the same text is a redelivery. Other text applies only when the edit
    // starts from the applied text (`changes.body.from`), and even then the order within the second is not certain
    // (an A → B → A revert can arrive out of order), so the comments are read again either way.
    const incoming = comment.body ?? ''
    if (incoming === synced.link.snapBody) return
    await tx
      .insert(githubSyncOp)
      .values({ id: randomUUID(), kind: 'comments_read', taskId: synced.comment.taskId })
      .onConflictDoNothing()
    const changes = (ctx.payload.changes ?? {}) as { body?: { from?: unknown } }
    if (!(ctx.action === 'edited' && changes.body?.from === synced.link.snapBody)) return
  }
  const loginOf = await githubLoginsOfUsers(
    tx,
    parseMentions(synced.comment.body).map((mention) => mention.id)
  )
  // In the same form as the snapshot: a comment Veerify posted for someone carries the via-Veerify line there.
  const via = stripViaVeerifyPrefix(stripAttemptMarker(synced.link.snapBody))
  const local =
    (via ? viaVeerifyPrefix(via.name) : '') + toGithubMarkdown(synced.comment.body, (id) => loginOf.get(id) ?? null)
  const merged = mergeComment(
    { body: local, updatedAt: synced.comment.updatedAt },
    { body: comment.body ?? '', updatedAt: remoteAt },
    synced.link.snapBody
  )
  const now = new Date()
  await tx
    .update(taskGithubComment)
    .set({ snapBody: merged.snapshot, remoteUpdatedAt: remoteAt, updatedAt: now })
    .where(eq(taskGithubComment.taskCommentId, synced.comment.id))
  if (merged.action !== 'apply_remote') return
  const body = await toVeerifyMarkdown(tx, projectId, comment.body ?? '')
  await tx.update(taskComment).set({ body, updatedAt: remoteAt }).where(eq(taskComment.id, synced.comment.id))
  const mentioned = await syncTaskMentions(tx, {
    projectId,
    taskId: synced.comment.taskId,
    commentId: synced.comment.id,
    body,
    previousBody: synced.comment.body,
  })
  const { notifyAs } = await actorFor(tx, projectId, commentAuthor(comment))
  const ref = await taskRefOf(tx, projectId, synced.comment.taskId)
  ctx.after.push(async () => {
    await publishTasksChanged(projectSpace(projectId))
    if (mentioned.length) {
      await notifyTaskMentioned({ task: ref, projectId, userIds: mentioned, actor: notifyAs, excerpt: body })
    }
  })
}

async function deleteSyncedComment(
  tx: Tx,
  ctx: DeliveryContext,
  input: { synced: SyncedComment; sender: Sender; projectId: string }
) {
  const { synced, sender, projectId } = input
  const now = new Date()
  await tx
    .update(taskGithubComment)
    .set({ state: 'deleted', updatedAt: now })
    .where(eq(taskGithubComment.taskCommentId, synced.comment.id))
  if (synced.comment.deletedAt) return
  await tx.update(taskComment).set({ deletedAt: now }).where(eq(taskComment.id, synced.comment.id))
  await tx.delete(taskMention).where(eq(taskMention.commentId, synced.comment.id))
  const { userId } = await actorFor(tx, projectId, sender)
  await recordTaskActivity(
    tx,
    synced.comment.taskId,
    userId,
    withSource([{ kind: 'comment_deleted', data: { commentId: synced.comment.id } }], sender)
  )
  ctx.after.push(() => publishTasksChanged(projectSpace(projectId)))
}
