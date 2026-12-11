import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
  TASK_TYPES,
  type TaskPriority,
  type TaskType,
} from './tasks'

/**
 * Per-repository settings of a GitHub connection (Stage 07C, `stage-07-github-sync.md` "Changes before building 07C"),
 * shared by the server (`server/services/github/repos.ts`, the sync) and the Repository settings dialog. Pure.
 */

/** `both`: two-way. `from_github`: GitHub → Veerify only, Veerify never writes to the repository. */
export const SYNC_DIRECTIONS = ['both', 'from_github'] as const
export type SyncDirection = (typeof SYNC_DIRECTIONS)[number]

export const SYNC_DIRECTION_LABELS: Record<SyncDirection, string> = {
  both: 'Two-way',
  from_github: 'One-way (GitHub → Veerify)',
}

/** What one-way leaves on the Veerify side: shown before an admin saves it, and kept in the dialog while it is on. */
export const ONE_WAY_NOT_SENT = [
  'Edits to title, description, type and priority',
  'Status changes (marking Done does not close the issue, reopening does not reopen it)',
  'Assignee changes',
  'Comments, comment edits and comments made internal',
  'Deleting a task (its issue stays open)',
  'New issues: Create GitHub issue and feedback issues cannot use this repository',
] as const

export const ONE_WAY_BACK_TO_TWO_WAY =
  'Switching back to two-way sends what is still different in Veerify to GitHub. Comments written meanwhile are not sent.'

export function isSyncDirection(value: unknown): value is SyncDirection {
  return typeof value === 'string' && (SYNC_DIRECTIONS as readonly string[]).includes(value)
}

/** A stored direction; anything unknown counts as two-way (the database check allows only the two). */
export function syncDirectionOf(row: { syncDirection?: string | null }): SyncDirection {
  return row.syncDirection === 'from_github' ? 'from_github' : 'both'
}

/** Whether Veerify may write to the repository of this connection. */
export function writesToGithub(row: { syncDirection?: string | null }): boolean {
  return syncDirectionOf(row) === 'both'
}

/**
 * Which routed open issues auto-import takes: `assigned` (at least one assignee can open the project) or `all` (also
 * unassigned issues, and issues assigned only to people outside the project).
 */
export const AUTO_IMPORT_SCOPES = ['assigned', 'all'] as const
export type AutoImportScope = (typeof AUTO_IMPORT_SCOPES)[number]

export const AUTO_IMPORT_SCOPE_LABELS: Record<AutoImportScope, string> = {
  assigned: 'Assigned to project members',
  all: 'All open issues',
}

export function isAutoImportScope(value: unknown): value is AutoImportScope {
  return typeof value === 'string' && (AUTO_IMPORT_SCOPES as readonly string[]).includes(value)
}

/** A stored scope; anything unknown counts as `assigned` (the narrower one). */
export function autoImportScopeOf(row: { autoImportScope?: string | null }): AutoImportScope {
  return row.autoImportScope === 'all' ? 'all' : 'assigned'
}

/** The type and priority an imported issue gets when its labels do not say (`null` = `task` / `none`). */
export function importDefaultsOf(row: { defaultType?: string | null; defaultPriority?: string | null }): {
  type: TaskType
  priority: TaskPriority
} {
  const type = (TASK_TYPES as readonly string[]).includes(row.defaultType ?? '')
    ? (row.defaultType as TaskType)
    : 'task'
  const priority = (TASK_PRIORITIES as readonly string[]).includes(row.defaultPriority ?? '')
    ? (row.defaultPriority as TaskPriority)
    : 'none'
  return { type, priority }
}

/** The label convention, as the dialog shows it (fixed: `type:*` and `priority:*` labels, Stage 07 decision 5). */
export const TYPE_LABEL_ROWS = TASK_TYPES.map((type) => ({ label: `type:${type}`, value: TASK_TYPE_LABELS[type] }))
export const PRIORITY_LABEL_ROWS = TASK_PRIORITIES.filter((priority) => priority !== 'none').map((priority) => ({
  label: `priority:${priority}`,
  value: TASK_PRIORITY_LABELS[priority],
}))

interface ConnectionLike {
  autoImport: boolean | null
  /** Older servers leave it out: `assigned`. */
  autoImportScope?: AutoImportScope
  syncDirection: SyncDirection
  labelFilter: string | null
}

/** The one-line summary a repository row shows under its name. */
export function connectionSummary(connection: ConnectionLike): string {
  const parts = [
    SYNC_DIRECTION_LABELS[connection.syncDirection] ?? SYNC_DIRECTION_LABELS.both,
    connection.autoImport !== true
      ? 'no automatic import'
      : autoImportScopeOf(connection) === 'all'
        ? 'imports all open issues'
        : 'imports assigned issues',
  ]
  if (connection.labelFilter) parts.push(`label filter “${connection.labelFilter}”`)
  return parts.join(' · ')
}

export interface RepoSettingsForm {
  autoImport: boolean
  autoImportScope: AutoImportScope
  syncDirection: SyncDirection
  defaultType: TaskType
  defaultPriority: TaskPriority
  labelFilter: string
}

/** The PATCH body for what the dialog changed (nothing when nothing did). */
export function repoSettingsChanges(
  connection: Omit<ConnectionLike, 'autoImport' | 'labelFilter'> & {
    autoImport: boolean | null
    labelFilter: string | null
    defaultType: TaskType
    defaultPriority: TaskPriority
  },
  form: RepoSettingsForm
): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  if (form.autoImport !== (connection.autoImport === true)) changes.autoImport = form.autoImport
  if (form.autoImportScope !== autoImportScopeOf(connection)) changes.autoImportScope = form.autoImportScope
  if (form.syncDirection !== connection.syncDirection) changes.syncDirection = form.syncDirection
  if (form.defaultType !== connection.defaultType) changes.defaultType = form.defaultType
  if (form.defaultPriority !== connection.defaultPriority) changes.defaultPriority = form.defaultPriority
  const label = form.labelFilter.trim()
  if (label !== (connection.labelFilter ?? '')) changes.labelFilter = label || null
  return changes
}
