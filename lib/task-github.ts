/** How the task UI words a task's GitHub state (`TaskDto.github`, Stage 07). */

export type TaskGithubBadge = 'conflict' | 'unassigned' | 'broken' | 'not_syncing'

export interface TaskGithubState {
  repoFullName: string
  number: number | null
  url: string | null
  state: 'pending_create' | 'linked' | 'broken'
  brokenReason: 'deleted' | 'transferred' | 'not_found' | null
  syncState: 'syncing' | 'paused' | 'broken' | 'pending'
  pausedReason: 'tasks_off' | 'not_connected' | 'access_lost' | 'suspended' | 'not_shared' | null
  badges: TaskGithubBadge[]
  conflictFields: string[]
  conflicts?: { field: string; veerify: unknown; github: unknown; detectedAt: string }[]
  syncError?: string | null
  githubOnlyAssignees: { id: number; login: string; avatarUrl?: string | null }[]
}

const BROKEN: Record<NonNullable<TaskGithubState['brokenReason']>, string> = {
  deleted: 'Issue deleted',
  transferred: 'Issue moved',
  not_found: 'Issue not found',
}

export function githubBadgeLabel(badge: TaskGithubBadge, github: Pick<TaskGithubState, 'brokenReason'> | null): string {
  switch (badge) {
    case 'conflict':
      return 'Conflict'
    case 'unassigned':
      return 'Unassigned on GitHub'
    case 'broken':
      return BROKEN[github?.brokenReason ?? 'not_found'] ?? 'Issue link broken'
    case 'not_syncing':
      return 'Not syncing'
    default:
      return badge
  }
}

const PAUSED: Record<NonNullable<TaskGithubState['pausedReason']>, string> = {
  tasks_off: 'Tasks is off for this project.',
  not_connected: 'The repository is no longer connected to this project.',
  access_lost: 'The GitHub app lost access to the repository.',
  suspended: 'The GitHub app is suspended on GitHub.',
  not_shared: 'A project admin has not confirmed sharing this repository’s issues with the project.',
}

const FIELD_LABELS: Record<string, string> = {
  title: 'title',
  description: 'description',
  assignees: 'assignees',
  type: 'type',
  priority: 'priority',
  open: 'open / closed',
}

/** One sentence about the sync for the task page. */
export function githubSyncSentence(github: TaskGithubState): string {
  if (github.syncState === 'broken') {
    if (github.brokenReason === 'deleted') return 'The issue was deleted on GitHub. The task stays as it is.'
    if (github.brokenReason === 'transferred') {
      return 'The issue moved to a repository this project is not connected to. The task stays as it is.'
    }
    return 'The issue cannot be found on GitHub. The task stays as it is.'
  }
  if (github.syncState === 'pending') {
    return github.syncError
      ? `The issue is being created on GitHub. Sync pending: ${github.syncError}`
      : 'The issue is being created on GitHub.'
  }
  if (github.syncState === 'paused') {
    return `Not syncing: ${PAUSED[github.pausedReason ?? 'not_connected']} Changes resume when it is back.`
  }
  if (github.conflictFields.length) {
    const fields = github.conflictFields.map((field) => FIELD_LABELS[field] ?? field).join(', ')
    return `Changed differently here and on GitHub: ${fields}. Neither side was overwritten.`
  }
  if (github.syncError) return `Sync pending: ${github.syncError}`
  return 'Synced with GitHub.'
}

/** A repository connection as `GET /api/tasks/projects/:id/github/connections` lists it (the parts used here). */
export interface TaskGithubConnection {
  id: string
  repoFullName: string
  accessLost: boolean
  contentShared: boolean
  /** `both` or `from_github` (07C); older servers leave it out. */
  syncDirection?: 'both' | 'from_github'
}

/** The project's repository connections, or none when GitHub is not set up or they cannot be read. */
export async function loadGithubConnections(projectId: string): Promise<TaskGithubConnection[]> {
  try {
    // Untyped on purpose: the route-typed `$fetch` overload is too deep for this shared module.
    const get = globalThis.$fetch as unknown as (
      url: string
    ) => Promise<{ data?: { connections?: TaskGithubConnection[] } }>
    const response = await get(`/api/tasks/projects/${projectId}/github/connections`)
    return response?.data?.connections ?? []
  } catch {
    return []
  }
}

/**
 * Connections offered for a new issue: not access-lost, and allowed to share their issues with the project. (A suspended
 * installation is not visible here; the create request then answers 409 with that reason.)
 */
export function usableGithubConnections(connections: TaskGithubConnection[]): TaskGithubConnection[] {
  // A repository synced GitHub → Veerify only takes no new issues from Veerify (07C).
  return connections.filter((item) => !item.accessLost && item.contentShared && item.syncDirection !== 'from_github')
}

const LAST_CONNECTION_KEY = 'veerify.tasks.githubConnection.'

/**
 * The repository a new issue goes to by default: the last one picked in this project (remembered in this browser),
 * else the first. With `picked`, remembers it.
 */
export function rememberGithubConnection(projectId: string, usable: TaskGithubConnection[], picked?: string): string {
  try {
    if (picked) localStorage.setItem(LAST_CONNECTION_KEY + projectId, picked)
    const last = localStorage.getItem(LAST_CONNECTION_KEY + projectId)
    if (last && usable.some((item) => item.id === last)) return last
  } catch {
    // Storage unavailable: the first repository.
  }
  return picked ?? usable[0]?.id ?? ''
}

/** The import route's limit: issues imported at once. */
export const GITHUB_IMPORT_MAX = 50

/**
 * Select-all of the issue picker, over the issues listed now (the current filter and search): `all` when every
 * importable listed issue that fits under `max` is picked, `some` when only part, `none` otherwise.
 */
export function importSelectionState(
  issues: readonly { number: number; status: string }[],
  selected: readonly number[],
  max = GITHUB_IMPORT_MAX
): 'all' | 'some' | 'none' {
  const importable = issues.filter((issue) => issue.status === 'importable').map((issue) => issue.number)
  const picked = importable.filter((number) => selected.includes(number))
  if (!picked.length) return 'none'
  return picked.length >= Math.min(importable.length, max) ? 'all' : 'some'
}

/**
 * The selection after select-all is toggled: picks the listed importable issues in order (keeping earlier picks) up
 * to `max`, or, when they are all picked already, clears the listed ones.
 */
export function toggleImportSelection(
  issues: readonly { number: number; status: string }[],
  selected: readonly number[],
  max = GITHUB_IMPORT_MAX
): number[] {
  const importable = issues.filter((issue) => issue.status === 'importable').map((issue) => issue.number)
  if (allImportablePicked(issues, selected, max)) return selected.filter((number) => !importable.includes(number))
  const next = [...selected]
  for (const number of importable) {
    if (next.length >= max) break
    if (!next.includes(number)) next.push(number)
  }
  return next
}

function allImportablePicked(
  issues: readonly { number: number; status: string }[],
  selected: readonly number[],
  max: number
) {
  return importSelectionState(issues, selected, max) === 'all'
}
