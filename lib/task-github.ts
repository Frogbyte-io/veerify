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
  if (github.syncState === 'pending') return 'The issue is being created on GitHub.'
  if (github.syncState === 'paused') {
    return `Not syncing: ${PAUSED[github.pausedReason ?? 'not_connected']} Changes resume when it is back.`
  }
  if (github.conflictFields.length) {
    const fields = github.conflictFields.map((field) => FIELD_LABELS[field] ?? field).join(', ')
    return `Changed differently here and on GitHub: ${fields}. Neither side was overwritten.`
  }
  return 'Synced with GitHub.'
}
