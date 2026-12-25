import { and, eq, inArray, or } from 'drizzle-orm'
import { createError } from 'h3'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import {
  githubInstallation,
  githubIssueMarker,
  githubRepoConnection,
  taskGithubIssue,
} from '~/server/database/schema/github'
import { task } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { formatTaskKey } from '~/lib/tasks'
import { filterProjectAccess } from '~/server/utils/project-access'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { projectSpace } from '~/server/services/tasks/space'
import { spaceInfo } from '~/server/services/tasks/tasks'
import { installationAuth } from './actor-token'
import type { GithubAppConfig } from './config'
import {
  getIssue,
  getRepository,
  listOpenIssuesForPicker,
  PICKER_PAGE_SIZE,
  searchIssues,
  type CallContext,
} from './issues-api'
import { GithubApiError } from './http'
import { labelNames, type GithubIssuePayload } from './mapping'
import { fromGithub } from './repos'
import { routeIssue } from './routing'
import { deliverySharesContent, visibilityOf, type RepoVisibility } from './sharing'
import { applyAsInstallation } from './sync-apply'
import { importPickedIssue, type PickedImportOutcome } from './sync-inbound'
import { kickSyncOps } from './sync-kick'

/**
 * The pick-and-import page (Stage 07C, `stage-07-github-sync.md` "Import picker"): open issues of one connected
 * repository, read with the installation token, each with what importing it would do; and the import itself, which
 * runs the same create-and-link code as auto-import under a delivery's locks (`importPickedIssue`). Project names are
 * never shown for issues another project has or would get.
 */

export type PickerFilter = 'mine' | 'unassigned' | 'all'

export type PickerIssueStatus = 'importable' | 'linked' | 'linked_elsewhere' | 'routed_elsewhere'

export interface PickerIssueDto {
  number: number
  title: string
  url: string
  labels: string[]
  assignees: { login: string; avatarUrl: string | null }[]
  author: string | null
  createdAt: string | null
  status: PickerIssueStatus
  /** The task's key (and project) when it is linked to a task the viewer can open. */
  task: { key: string; projectId: string } | null
}

export interface PickerPage {
  repository: { connectionId: string; fullName: string }
  issues: PickerIssueDto[]
  page: number
  hasMore: boolean
  /** The viewer's GitHub login (for "Assigned to me"); null without a connected GitHub account. */
  viewerLogin: string | null
}

export const PICKER_IMPORT_MAX = 50
/** GitHub's search answers at most 1,000 results. */
const SEARCH_LIMIT = 1_000

function fail(statusCode: number, code: string, message: string): never {
  throw createError({
    statusCode,
    statusMessage:
      statusCode === 409
        ? 'Conflict'
        : statusCode === 404
          ? 'Not Found'
          : statusCode === 403
            ? 'Forbidden'
            : 'Bad Request',
    data: createErrorResponse(code, message),
  })
}

export interface PickerConnection {
  id: string
  projectId: string
  installationRowId: string
  installationId: number
  organizationId: string
  repoId: number
  repoFullName: string
  repoVisibility: string | null
  contentSharedAt: Date | null
}

/** The project's connection, usable for reading issues now (409 with the reason otherwise). */
export async function usableConnection(proj: { id: string; organizationId: string }, connectionId: string) {
  const [row] = await db
    .select({ connection: githubRepoConnection, installation: githubInstallation })
    .from(githubRepoConnection)
    .innerJoin(githubInstallation, eq(githubInstallation.id, githubRepoConnection.installationRowId))
    .where(and(eq(githubRepoConnection.id, connectionId), eq(githubRepoConnection.projectId, proj.id)))
  if (!row || row.installation.organizationId !== proj.organizationId) {
    fail(404, ErrorCode.NOT_FOUND, 'Repository connection not found')
  }
  if (row.connection.accessLostAt || row.installation.suspendedAt) {
    fail(409, ErrorCode.CONFLICT, 'The GitHub app cannot reach this repository right now')
  }
  if (!deliverySharesContent(row.connection, null)) {
    fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
  }
  return {
    id: row.connection.id,
    projectId: row.connection.projectId,
    installationRowId: row.installation.id,
    installationId: row.installation.installationId,
    organizationId: row.installation.organizationId,
    repoId: row.connection.repoId,
    repoFullName: row.connection.repoFullName,
    repoVisibility: row.connection.repoVisibility,
    contentSharedAt: row.connection.contentSharedAt,
  } satisfies PickerConnection
}

export async function readContext(config: GithubAppConfig, connection: PickerConnection): Promise<CallContext> {
  const auth = await installationAuth(config, connection.installationRowId, connection.repoId)
  return { config, auth: auth.auth, quotaKey: connection.installationRowId }
}

/**
 * The repository as GitHub says now (by id): its current name and visibility. Issue content is shown or imported only
 * when the connection may share it at that visibility (a repository made private needs the admin's confirmation).
 */
export async function currentRepository(ctx: CallContext, connection: PickerConnection) {
  const found = await getRepository(ctx, connection.repoId)
  if (!found || found.id !== connection.repoId || !found.full_name) {
    fail(409, ErrorCode.CONFLICT, 'The GitHub app cannot reach this repository right now')
  }
  const visibility: RepoVisibility = visibilityOf(found) ?? 'private'
  if (!deliverySharesContent(connection, visibility)) {
    fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
  }
  return { id: found.id, full_name: found.full_name, visibility }
}

/** Free text for GitHub's search: words only, so no qualifier (`repo:`, `org:`, …) can widen it to another repository. */
export function searchText(query: string): string {
  return query
    .split(/\s+/)
    .map((word) => word.replace(/["\\]/g, '').replace(/^[A-Za-z-]+:/, ''))
    .filter(Boolean)
    .slice(0, 10)
    .map((word) => `"${word}"`)
    .join(' ')
}

/** Whether the user can open the project's Tasks (project access and Tasks on). */
async function canOpenTasks(projectId: string, userId: string): Promise<boolean> {
  const [proj] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, projectId))
  if (!proj || !isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) return false
  return (await filterProjectAccess(projectId, [userId])).length > 0
}

/** The caller can still open the project and Tasks is on (checked again right before content is returned). */
async function requireStillAllowed(projectId: string, userId: string) {
  const [proj] = await db.select({ settings: project.settings }).from(project).where(eq(project.id, projectId))
  if (!proj || !(await filterProjectAccess(projectId, [userId])).length) {
    fail(404, ErrorCode.NOT_FOUND, 'Project not found')
  }
  if (!isModuleEnabled(proj.settings as Record<string, unknown> | null, 'tasksEnabled')) {
    fail(403, ErrorCode.FORBIDDEN, 'Tasks is not enabled for this project')
  }
}

async function viewerOf(userId: string) {
  const [row] = await db
    .select({ name: user.name, githubId: user.githubId, githubLogin: user.githubLogin })
    .from(user)
    .where(eq(user.id, userId))
  return {
    name: row?.name ?? 'Someone',
    githubId: row?.githubId && /^\d+$/.test(row.githubId) ? Number(row.githubId) : null,
    githubLogin: row?.githubLogin ?? null,
  }
}

/** One page of open issues of a connected repository, with what importing each would do. Any project member. */
export async function listPickerIssues(
  config: GithubAppConfig,
  input: {
    project: { id: string; organizationId: string }
    userId: string
    connectionId: string
    filter: PickerFilter
    query: string
    page: number
  }
): Promise<PickerPage> {
  const connection = await usableConnection(input.project, input.connectionId)
  const viewer = await viewerOf(input.userId)
  if (input.filter === 'mine' && !viewer.githubLogin) {
    fail(400, ErrorCode.VALIDATION_ERROR, 'Connect your GitHub account to list issues assigned to you')
  }
  const assignee = input.filter === 'mine' ? viewer.githubLogin! : input.filter === 'unassigned' ? 'none' : undefined
  const ctx = await fromGithub(() => readContext(config, connection))
  const repository = await fromGithub(() => currentRepository(ctx, connection))
  const text = searchText(input.query)
  let raw: GithubIssuePayload[]
  let hasMore: boolean
  if (text) {
    const qualifiers = [
      `repo:${repository.full_name}`,
      'is:issue',
      'is:open',
      input.filter === 'mine' ? `assignee:${viewer.githubLogin}` : input.filter === 'unassigned' ? 'no:assignee' : '',
      'in:title,body',
    ].filter(Boolean)
    // Search has its own rate limit: its answers do not count against the installation's core quota guard.
    const found = await fromGithub(() =>
      searchIssues({ ...ctx, quotaKey: undefined }, `${text} ${qualifiers.join(' ')}`, input.page)
    )
    // Only this repository's issues, whatever the search matched.
    const own = `/repos/${repository.full_name}`.toLowerCase()
    raw = found.items.filter((item) => !item.repository_url || item.repository_url.toLowerCase().endsWith(own))
    hasMore = input.page * PICKER_PAGE_SIZE < Math.min(found.total, SEARCH_LIMIT)
  } else {
    raw = await fromGithub(() => listOpenIssuesForPicker(ctx, connection.repoId, input.page, assignee))
    hasMore = raw.length === PICKER_PAGE_SIZE
  }
  // Read again after the issues: content listed after a change to private (or after an admin disconnected the
  // repository or withdrew sharing meanwhile) is never shown without the confirmation.
  const after = await fromGithub(() => currentRepository(ctx, connection))
  if (after.id !== repository.id) fail(409, ErrorCode.CONFLICT, 'The repository changed on GitHub. Please try again.')
  const open = raw.filter((item) => !item.pull_request && item.state !== 'closed')
  const described = await describeIssues(config, connection, repository.full_name, open, input.userId)
  // Last, right before answering: the caller can still open the project with Tasks on, and the same connection still
  // exists, reaches the repository and may share its issues at the visibility GitHub just reported.
  await requireStillAllowed(input.project.id, input.userId)
  const current = await usableConnection(input.project, input.connectionId)
  if (current.installationRowId !== connection.installationRowId || !deliverySharesContent(current, after.visibility)) {
    fail(409, ErrorCode.CONFLICT, 'A project admin must confirm sharing this repository’s issues first')
  }
  // Tasks in other projects are named (by key) only while the caller can still open those projects.
  const others = [
    ...new Set(
      described.map((item) => item.task?.projectId).filter((id): id is string => Boolean(id) && id !== input.project.id)
    ),
  ]
  const stillOpen = new Set<string>()
  for (const projectId of others) {
    if (await canOpenTasks(projectId, input.userId)) stillOpen.add(projectId)
  }
  const issues = described.map((item) =>
    item.task && item.task.projectId !== input.project.id && !stillOpen.has(item.task.projectId)
      ? { ...item, status: 'linked_elsewhere' as const, task: null }
      : item
  )
  return {
    repository: { connectionId: connection.id, fullName: repository.full_name },
    issues,
    page: input.page,
    hasMore,
    viewerLogin: viewer.githubLogin,
  }
}

/** What importing each issue would do, without naming projects the viewer cannot open. */
async function describeIssues(
  config: GithubAppConfig,
  connection: PickerConnection,
  fullName: string,
  issues: GithubIssuePayload[],
  viewerId: string
): Promise<PickerIssueDto[]> {
  if (!issues.length) return []
  const numbers = issues.map((item) => item.number)
  const nodeIds = issues.map((item) => item.node_id)
  const links = await db
    .select({
      repoId: taskGithubIssue.repoId,
      number: taskGithubIssue.issueNumber,
      nodeId: taskGithubIssue.issueNodeId,
      taskNumber: task.number,
      taskDeletedAt: task.deletedAt,
      projectId: task.projectId,
      organizationId: project.organizationId,
      settings: project.settings,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      or(
        inArray(taskGithubIssue.issueNodeId, nodeIds),
        and(eq(taskGithubIssue.repoId, connection.repoId), inArray(taskGithubIssue.issueNumber, numbers))
      )
    )
  const reserved = await db
    .select({
      repoId: githubIssueMarker.repoId,
      number: githubIssueMarker.issueNumber,
      nodeId: githubIssueMarker.issueNodeId,
    })
    .from(githubIssueMarker)
    .where(
      and(
        inArray(githubIssueMarker.kind, ['issue_transferred', 'issue_deleted']),
        or(
          inArray(githubIssueMarker.issueNodeId, nodeIds),
          and(eq(githubIssueMarker.repoId, connection.repoId), inArray(githubIssueMarker.issueNumber, numbers))
        )
      )
    )
  // Which linked projects the viewer can open with Tasks on (their live tasks are linked to by key), and their keys.
  const keyOf = new Map<string, string>()
  const openable = new Set<string>()
  const checked = new Set<string>()
  for (const link of links) {
    if (!link.projectId || checked.has(link.projectId) || link.organizationId !== connection.organizationId) continue
    checked.add(link.projectId)
    if (!isModuleEnabled(link.settings as Record<string, unknown> | null, 'tasksEnabled')) continue
    if (!(await filterProjectAccess(link.projectId, [viewerId])).length) continue
    openable.add(link.projectId)
    keyOf.set(link.projectId, (await spaceInfo(projectSpace(link.projectId)))?.key ?? '')
  }
  // The routing among this installation's connections of the repository (Tasks-on projects, reachable ones).
  const routable = await db
    .select({
      id: githubRepoConnection.id,
      projectId: githubRepoConnection.projectId,
      labelFilter: githubRepoConnection.labelFilter,
      isDefault: githubRepoConnection.isDefault,
      accessLostAt: githubRepoConnection.accessLostAt,
      settings: project.settings,
      createdAt: githubRepoConnection.createdAt,
    })
    .from(githubRepoConnection)
    .innerJoin(project, eq(project.id, githubRepoConnection.projectId))
    .where(
      and(
        eq(githubRepoConnection.installationRowId, connection.installationRowId),
        eq(githubRepoConnection.repoId, connection.repoId)
      )
    )
  const connections = routable
    .filter(
      (row) => !row.accessLostAt && isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
  const webUrl = config.webUrl
  return issues.map((issue) => {
    const link = links.find(
      (item) => item.nodeId === issue.node_id || (item.repoId === connection.repoId && item.number === issue.number)
    )
    const held = reserved.some(
      (item) => item.nodeId === issue.node_id || (item.repoId === connection.repoId && item.number === issue.number)
    )
    let status: PickerIssueStatus = 'importable'
    let linkedTask: PickerIssueDto['task'] = null
    if (link) {
      if (link.projectId && openable.has(link.projectId) && !link.taskDeletedAt) {
        status = 'linked'
        linkedTask = { key: formatTaskKey(keyOf.get(link.projectId) ?? '', link.taskNumber), projectId: link.projectId }
      } else status = 'linked_elsewhere'
    } else if (held) status = 'linked_elsewhere'
    else {
      const route = routeIssue(connections, labelNames(issue))
      if (route.connection && route.connection.projectId !== connection.projectId) status = 'routed_elsewhere'
    }
    return {
      number: issue.number,
      title: issue.title,
      url: `${webUrl}/${fullName}/issues/${issue.number}`,
      labels: labelNames(issue),
      assignees: (issue.assignees ?? []).map((item) => ({ login: item.login, avatarUrl: item.avatar_url ?? null })),
      author: issue.user?.login ?? null,
      createdAt: issue.created_at ?? null,
      status,
      task: linkedTask,
    }
  })
}

export type PickerImportOutcome =
  | { outcome: 'imported'; task: { id: string; key: string } }
  | { outcome: 'already_linked'; task: { key: string; projectId: string } | null }
  | { outcome: 'routed_elsewhere' | 'closed' | 'not_found' | 'not_syncing' | 'no_access' }

export type PickerImportResult = { number: number } & PickerImportOutcome

/**
 * Imports the picked issues of one connection into the project's Backlog, one after the other, each in its own
 * transaction (a failure leaves the others imported). Any project member. Issue numbers are read again from GitHub
 * (installation token): nothing the client sends but the numbers is trusted.
 */
export async function importPickedIssues(
  config: GithubAppConfig,
  input: { project: { id: string; organizationId: string }; userId: string; connectionId: string; numbers: number[] }
): Promise<PickerImportResult[]> {
  const connection = await usableConnection(input.project, input.connectionId)
  const viewer = await viewerOf(input.userId)
  const ctx = await fromGithub(() => readContext(config, connection))
  const fetched: { number: number; issue: GithubIssuePayload | null }[] = []
  for (const number of [...new Set(input.numbers)]) {
    try {
      fetched.push({ number, issue: await getIssue(ctx, connection.repoId, number) })
    } catch (error) {
      if (error instanceof GithubApiError && (error.status === 404 || error.status === 410)) {
        fetched.push({ number, issue: null })
      } else await fromGithub(() => Promise.reject(error))
    }
  }
  // Read after the issues: content fetched after a change to private is never imported without the confirmation.
  const repository = await fromGithub(() => currentRepository(ctx, connection))
  const results: PickerImportResult[] = []
  for (const { number, issue } of fetched) {
    if (!issue || issue.number !== number) {
      results.push({ number, outcome: 'not_found' })
      continue
    }
    const applied = await applyAsInstallation(connection.installationRowId, { issue, repository }, (tx, applyCtx) =>
      importPickedIssue(tx, applyCtx, {
        projectId: connection.projectId,
        connectionId: connection.id,
        user: { id: input.userId, ...viewer },
      })
    )
    results.push({ number, ...(await toResult(applied?.result ?? { outcome: 'not_syncing' }, input.userId)) })
  }
  kickSyncOps()
  return results
}

async function toResult(result: PickedImportOutcome, viewerId: string): Promise<PickerImportOutcome> {
  if (result.outcome === 'imported') return { outcome: 'imported', task: { id: result.taskId, key: result.key } }
  if (result.outcome !== 'already_linked') return { outcome: result.outcome }
  if (!result.taskId) return { outcome: 'already_linked', task: null }
  const [row] = await db
    .select({ number: task.number, projectId: task.projectId, deletedAt: task.deletedAt })
    .from(task)
    .where(eq(task.id, result.taskId))
  // Named only when the caller can open it: a live task, in a project they can open with Tasks on.
  if (!row?.projectId || row.deletedAt || !(await canOpenTasks(row.projectId, viewerId))) {
    return { outcome: 'already_linked', task: null }
  }
  const key = (await spaceInfo(projectSpace(row.projectId)))?.key ?? ''
  return { outcome: 'already_linked', task: { key: formatTaskKey(key, row.number), projectId: row.projectId } }
}
