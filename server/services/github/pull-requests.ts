import { createHash, randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubPullRequestState,
  githubRepoConnection,
  taskGithubIssue,
  taskGithubPullRequest,
} from '~/server/database/schema/github'
import { task, taskProjectSettings } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { TASK_KEY_PATTERN } from '~/lib/tasks'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { projectSpace } from '~/server/services/tasks/space'
import { readGithubAppConfig, type GithubAppConfig } from './config'
import { GithubApiError } from './http'
import { getPullRequest, type CallContext } from './issues-api'
import { enqueueSyncOp } from './outbox'
import { connectionSharesContent, deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'
import { applyAsInstallation } from './sync-apply'
import { kickSyncOps } from './sync-kick'
import {
  applyDeliveredVisibility,
  lockRepositoryConnections,
  publishProjectsAfter,
  type DeliveryContext,
  type Tx,
} from './sync-inbound'

/**
 * Pull requests connected to tasks (#230 Stage C). A `pull_request` delivery is matched to tasks of the projects its
 * repository is connected to (and may share content with): through the task's linked issue (`fixes #12`,
 * `closes owner/repo#12`, `refs #12`, or the issue's URL, in the title or body) and through the task key in the title or
 * the branch name (`TEAM-42`). Each match is a `task_github_pull_request` row; a later delivery that no longer matches
 * a task removes its row. Nothing is ever written to GitHub.
 */

export type PullRequestState = 'open' | 'closed' | 'merged'

export interface ParsedPullRequest {
  number: number
  nodeId: string
  title: string
  body: string
  state: PullRequestState
  draft: boolean
  headRef: string
  updatedAt: Date
}

/** What the task API shows of a connected pull request. */
export interface TaskPullRequestDto {
  repoFullName: string
  number: number
  title: string
  url: string
  state: PullRequestState
  draft: boolean
  /** `issue`: it refers to the task's GitHub issue; `key`: it names the task key. */
  matchedBy: 'issue' | 'key'
}

/** Deliveries that can change what a pull request is or refers to. */
const PULL_REQUEST_ACTIONS = new Set([
  'opened',
  'edited',
  'closed',
  'reopened',
  'ready_for_review',
  'converted_to_draft',
  'synchronize',
])

function safeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export function parsePullRequest(value: unknown): ParsedPullRequest | null {
  const pr = value as Record<string, unknown> | null | undefined
  if (!pr || typeof pr !== 'object') return null
  const number = safeId(pr.number)
  if (!number || typeof pr.node_id !== 'string' || !pr.node_id) return null
  if (typeof pr.updated_at !== 'string') return null
  const updatedAt = new Date(pr.updated_at)
  if (Number.isNaN(updatedAt.getTime())) return null
  const merged = pr.merged === true || (typeof pr.merged_at === 'string' && pr.merged_at !== '')
  const state: PullRequestState = merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open'
  const head = pr.head as { ref?: unknown } | null | undefined
  return {
    number,
    nodeId: pr.node_id,
    title: typeof pr.title === 'string' ? pr.title : '',
    body: typeof pr.body === 'string' ? pr.body : '',
    state,
    draft: pr.draft === true,
    headRef: typeof head?.ref === 'string' ? head.ref : '',
    updatedAt,
  }
}

interface DeliveredRepository {
  id: number
  fullName: string
  visibility: RepoVisibility | null
}

function parseRepository(value: unknown): DeliveredRepository | null {
  const repo = value as { id?: unknown; full_name?: unknown; visibility?: unknown; private?: unknown } | null
  const id = safeId(repo?.id)
  return id && typeof repo?.full_name === 'string' && repo.full_name
    ? { id, fullName: repo.full_name, visibility: visibilityOf(repo) }
    : null
}

const REPO = String.raw`[\w.-]+/[\w.-]+`
const ONE_REF = String.raw`(?:(?:${REPO})?#\d+|https?://[^\s/]+/${REPO}/issues/\d+)`
const KEYWORDS = String.raw`close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|references|part of|related to`
const REF_LIST = new RegExp(
  String.raw`(?<![\w-])(?:${KEYWORDS})\s*:?\s+(${ONE_REF}(?:\s*(?:,|and|&)?\s*${ONE_REF})*)`,
  'gi'
)
const EACH_REF = new RegExp(String.raw`(?:(${REPO})?#(\d+)|https?://[^\s/]+/(${REPO})/issues/(\d+))`, 'gi')

/**
 * The issues a pull request's text refers to with a closing or reference keyword (`fixes #12`, `closes a/b#3, #4`,
 * `refs https://github.com/a/b/issues/5`); `#12` alone is the pull request's own repository. Repositories are lower
 * case.
 */
export function issueRefsIn(text: string, repoFullName: string): { repo: string; number: number }[] {
  const own = repoFullName.toLowerCase()
  const seen = new Map<string, { repo: string; number: number }>()
  for (const list of text.matchAll(REF_LIST)) {
    for (const ref of list[1].matchAll(EACH_REF)) {
      const repo = (ref[1] || ref[3] || own).toLowerCase()
      const number = Number(ref[2] || ref[4])
      if (!Number.isSafeInteger(number) || number <= 0) continue
      seen.set(`${repo}#${number}`, { repo, number })
    }
  }
  return [...seen.values()]
}

/** Task keys (`TEAM-42`, `team-42` in a branch name) in the given texts, upper case and without repeats. */
export function taskKeyRefsIn(texts: string[]): { prefix: string; number: number }[] {
  const seen = new Map<string, { prefix: string; number: number }>()
  for (const text of texts) {
    for (const match of text.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})(?!\d)/g)) {
      const prefix = match[1].toUpperCase()
      const number = Number(match[2])
      if (!TASK_KEY_PATTERN.test(prefix) || number <= 0) continue
      seen.set(`${prefix}-${number}`, { prefix, number })
    }
  }
  return [...seen.values()]
}

/** Open first, then merged, then closed; newest first within each. */
export function sortPullRequests<T extends { state: PullRequestState; number: number }>(items: T[]): T[] {
  const rank: Record<PullRequestState, number> = { open: 0, merged: 1, closed: 2 }
  return [...items].sort((a, b) => rank[a.state] - rank[b.state] || b.number - a.number)
}

/** What of a pull request decides its matches and what tasks show of it. */
function contentHashOf(pr: ParsedPullRequest): string {
  return createHash('sha256')
    .update(JSON.stringify([pr.title, pr.body, pr.state, pr.draft, pr.headRef]))
    .digest('hex')
}

/**
 * Applies a `pull_request` delivery inside its transaction (the webhook holds the workspace repository locks and the
 * installation share locks), or the pull request the worker read (action `read`). Older than what was applied: nothing.
 * With the same `updated_at` (GitHub's have one-second resolution) but other content, a delivery's order is unknown: the
 * pull request is queued to be read instead. Projects whose tasks gained, changed or lost a pull request are told to
 * refetch after the commit.
 */
export async function applyPullRequestEvent(tx: Tx, ctx: DeliveryContext): Promise<void> {
  const repo = parseRepository(ctx.payload.repository)
  if (!repo) return
  // Any delivery saying the repository is private now marks its connections so, like issue deliveries.
  const locked = await lockRepositoryConnections(tx, ctx.installation, [repo.id])
  publishProjectsAfter(ctx, await applyDeliveredVisibility(tx, locked, repo.visibility))
  const isRead = ctx.action === 'read'
  if (!isRead && !PULL_REQUEST_ACTIONS.has(ctx.action ?? '')) return
  const pr = parsePullRequest(ctx.payload.pull_request)
  if (!pr) return

  // Only links of this workspace's tasks (and of tasks that became personal, whose links go): the repository may have
  // moved to another workspace, whose links a late delivery of the old installation must not touch.
  const { organizationId } = ctx.installation
  const existing = await tx
    .select({
      id: taskGithubPullRequest.id,
      taskId: taskGithubPullRequest.taskId,
      remoteUpdatedAt: taskGithubPullRequest.remoteUpdatedAt,
      projectId: task.projectId,
    })
    .from(taskGithubPullRequest)
    .innerJoin(task, eq(task.id, taskGithubPullRequest.taskId))
    .leftJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        eq(taskGithubPullRequest.repoId, repo.id),
        eq(taskGithubPullRequest.prNumber, pr.number),
        or(eq(project.organizationId, organizationId), isNull(task.projectId))
      )
    )
  // An older delivery arriving late changes nothing.
  if (existing.some((row) => row.remoteUpdatedAt.getTime() > pr.updatedAt.getTime())) return
  const stateKey = and(
    eq(githubPullRequestState.organizationId, organizationId),
    eq(githubPullRequestState.repoId, repo.id),
    eq(githubPullRequestState.prNumber, pr.number)
  )
  const [applied] = await tx.select().from(githubPullRequestState).where(stateKey)
  if (applied && applied.remoteUpdatedAt.getTime() > pr.updatedAt.getTime()) return

  // Projects this repository may share content with: connected in this workspace, reachable and shared.
  const connections = ctx.installation.suspendedAt
    ? []
    : await tx
        .select({
          id: githubRepoConnection.id,
          projectId: githubRepoConnection.projectId,
          accessLostAt: githubRepoConnection.accessLostAt,
          repoVisibility: githubRepoConnection.repoVisibility,
          contentSharedAt: githubRepoConnection.contentSharedAt,
          suspendedAt: githubInstallation.suspendedAt,
        })
        .from(githubRepoConnection)
        .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
        .where(and(eq(githubRepoConnection.repoId, repo.id), eq(githubInstallation.organizationId, organizationId)))
  const shared = connections.filter(
    (item) => !item.accessLostAt && !item.suspendedAt && deliverySharesContent(item, repo.visibility)
  )
  const projectIds = [...new Set(shared.map((item) => item.projectId))]

  const contentHash = contentHashOf(pr)
  if (
    !isRead &&
    shared.length &&
    applied?.remoteUpdatedAt.getTime() === pr.updatedAt.getTime() &&
    applied.contentHash !== contentHash
  ) {
    await tx
      .update(githubPullRequestState)
      .set({ readNeeded: true, readToken: randomUUID(), updatedAt: new Date() })
      .where(stateKey)
    await enqueueSyncOp(tx, { kind: 'repo_read', connectionId: shared[0]!.id })
    ctx.after.push(async () => kickSyncOps())
    return
  }

  const matches = new Map<string, { projectId: string; by: 'issue' | 'key' }>()
  if (projectIds.length) {
    const refs = issueRefsIn(`${pr.title}\n${pr.body}`, repo.fullName)
    if (refs.length) {
      const linked = await tx
        .select({
          taskId: taskGithubIssue.taskId,
          projectId: task.projectId,
          repoFullName: taskGithubIssue.repoFullName,
          issueNumber: taskGithubIssue.issueNumber,
        })
        .from(taskGithubIssue)
        .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
        .where(
          and(
            inArray(task.projectId, projectIds),
            isNull(task.deletedAt),
            eq(taskGithubIssue.state, 'linked'),
            inArray(taskGithubIssue.issueNumber, [...new Set(refs.map((ref) => ref.number))])
          )
        )
      for (const row of linked) {
        const fits = refs.some((ref) => ref.number === row.issueNumber && ref.repo === row.repoFullName.toLowerCase())
        if (fits && row.projectId) matches.set(row.taskId, { projectId: row.projectId, by: 'issue' })
      }
    }
    const keys = taskKeyRefsIn([pr.title, pr.headRef])
    if (keys.length) {
      const named = await tx
        .select({ taskId: task.id, projectId: task.projectId, prefix: taskProjectSettings.key, number: task.number })
        .from(task)
        .innerJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
        .where(
          and(
            inArray(task.projectId, projectIds),
            isNull(task.deletedAt),
            inArray(taskProjectSettings.key, [...new Set(keys.map((key) => key.prefix))]),
            inArray(task.number, [...new Set(keys.map((key) => key.number))])
          )
        )
      for (const row of named) {
        const fits = keys.some((key) => key.prefix === row.prefix && key.number === row.number)
        if (fits && row.projectId && !matches.has(row.taskId)) {
          matches.set(row.taskId, { projectId: row.projectId, by: 'key' })
        }
      }
    }
  }

  const changed = new Set<string>()
  const gone = existing.filter((row) => !matches.has(row.taskId))
  if (gone.length) {
    await tx.delete(taskGithubPullRequest).where(
      inArray(
        taskGithubPullRequest.id,
        gone.map((row) => row.id)
      )
    )
    for (const row of gone) if (row.projectId) changed.add(row.projectId)
  }
  const now = new Date()
  for (const [taskId, match] of matches) {
    const values = {
      repoFullName: repo.fullName,
      prNodeId: pr.nodeId,
      title: pr.title.slice(0, 500),
      state: pr.state,
      draft: pr.draft,
      headRef: pr.headRef.slice(0, 255),
      matchedBy: match.by,
      remoteUpdatedAt: pr.updatedAt,
      updatedAt: now,
    }
    await tx
      .insert(taskGithubPullRequest)
      .values({ id: randomUUID(), taskId, repoId: repo.id, prNumber: pr.number, createdAt: now, ...values })
      .onConflictDoUpdate({
        target: [taskGithubPullRequest.taskId, taskGithubPullRequest.repoId, taskGithubPullRequest.prNumber],
        set: values,
      })
    changed.add(match.projectId)
  }
  if (applied || projectIds.length || existing.length) {
    const state = {
      remoteUpdatedAt: pr.updatedAt,
      contentHash,
      readNeeded: false,
      readToken: null,
      updatedAt: now,
    }
    await tx
      .insert(githubPullRequestState)
      .values({ organizationId, repoId: repo.id, prNumber: pr.number, ...state })
      .onConflictDoUpdate({
        target: [githubPullRequestState.organizationId, githubPullRequestState.repoId, githubPullRequestState.prNumber],
        set: state,
      })
  }
  for (const projectId of changed) ctx.after.push(() => publishTasksChanged(projectSpace(projectId)))
}

/**
 * Reads the repository's pull requests whose last deliveries could not be ordered (`readNeeded`) and applies them like
 * a delivery (run by the connection's `repo_read`). The answer names its repository's visibility, so content of one that
 * turned private is not applied. Errors other than "not there" fail the op, which retries with its backoff.
 */
export async function readPendingPullRequests(
  config: GithubAppConfig,
  read: CallContext,
  connection: { installationRowId: string; organizationId: string; repoId: number }
): Promise<void> {
  const pending = await db
    .select()
    .from(githubPullRequestState)
    .where(
      and(
        eq(githubPullRequestState.organizationId, connection.organizationId),
        eq(githubPullRequestState.repoId, connection.repoId),
        eq(githubPullRequestState.readNeeded, true)
      )
    )
  for (const row of pending) {
    const key = and(
      eq(githubPullRequestState.organizationId, row.organizationId),
      eq(githubPullRequestState.repoId, row.repoId),
      eq(githubPullRequestState.prNumber, row.prNumber)
    )
    let pullRequest: Record<string, unknown> | null = null
    try {
      pullRequest = await getPullRequest(read, row.repoId, row.prNumber)
    } catch (error) {
      if (!(error instanceof GithubApiError) || error.rateLimited || ![403, 404, 410].includes(error.status))
        throw error
    }
    const repository = parseRepository((pullRequest?.base as { repo?: unknown } | undefined)?.repo)
    if (!pullRequest || repository?.id !== row.repoId) {
      // Not readable: what was applied stays until the next delivery.
      await db
        .update(githubPullRequestState)
        .set({ readNeeded: false, readToken: null })
        .where(and(key, eq(githubPullRequestState.readToken, row.readToken!)))
      continue
    }
    const payload = {
      repository: { id: repository.id, full_name: repository.fullName, visibility: repository.visibility },
      pull_request: pullRequest,
    }
    await applyAsInstallation(connection.installationRowId, payload, async (tx, ctx) => {
      const [current] = await tx.select().from(githubPullRequestState).where(key).for('update')
      // Applied or asked for again since GitHub was asked: that delivery, or the read it queued, decides.
      if (!current?.readNeeded || current.readToken !== row.readToken) return
      await applyPullRequestEvent(tx, ctx)
    })
  }
}

/**
 * The pull requests of the given tasks, by task id: only through a connection of the task's project to the
 * repository that is reachable and may share its content, and only while Tasks is on in the project.
 */
export async function pullRequestsOfTasks(
  rows: { id: string; projectId: string | null }[]
): Promise<Map<string, TaskPullRequestDto[]>> {
  const result = new Map<string, TaskPullRequestDto[]>()
  const projectTasks = rows.filter((row) => row.projectId)
  if (!projectTasks.length) return result
  const stored = await db
    .select()
    .from(taskGithubPullRequest)
    .where(
      inArray(
        taskGithubPullRequest.taskId,
        projectTasks.map((row) => row.id)
      )
    )
  if (!stored.length) return result
  const projectOf = new Map(projectTasks.map((row) => [row.id, row.projectId!]))
  const projectIds = [...new Set(stored.map((row) => projectOf.get(row.taskId)!))]
  const repoIds = [...new Set(stored.map((row) => row.repoId))]
  const [projects, connections] = await Promise.all([
    db
      .select({ id: project.id, organizationId: project.organizationId, settings: project.settings })
      .from(project)
      .where(inArray(project.id, projectIds)),
    db
      .select({
        projectId: githubRepoConnection.projectId,
        repoId: githubRepoConnection.repoId,
        accessLostAt: githubRepoConnection.accessLostAt,
        repoVisibility: githubRepoConnection.repoVisibility,
        contentSharedAt: githubRepoConnection.contentSharedAt,
        organizationId: githubInstallation.organizationId,
        suspendedAt: githubInstallation.suspendedAt,
      })
      .from(githubRepoConnection)
      .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
      .where(and(inArray(githubRepoConnection.projectId, projectIds), inArray(githubRepoConnection.repoId, repoIds))),
  ])
  const projectById = new Map(projects.map((row) => [row.id, row]))
  const webUrl = readGithubAppConfig()?.webUrl ?? 'https://github.com'
  for (const row of stored) {
    const projectId = projectOf.get(row.taskId)!
    const proj = projectById.get(projectId)
    if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) continue
    const shared = connections.some(
      (item) =>
        item.projectId === projectId &&
        item.repoId === row.repoId &&
        item.organizationId === proj.organizationId &&
        !item.accessLostAt &&
        !item.suspendedAt &&
        connectionSharesContent(item)
    )
    if (!shared) continue
    const list = result.get(row.taskId) ?? []
    list.push({
      repoFullName: row.repoFullName,
      number: row.prNumber,
      title: row.title,
      url: `${webUrl}/${row.repoFullName}/pull/${row.prNumber}`,
      state: row.state as PullRequestState,
      draft: row.draft,
      matchedBy: row.matchedBy as 'issue' | 'key',
    })
    result.set(row.taskId, list)
  }
  for (const [taskId, list] of result) result.set(taskId, sortPullRequests(list))
  return result
}
