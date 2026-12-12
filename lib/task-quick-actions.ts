/**
 * Quick actions on tasks (Stage 09): the Done checkbox, bulk changes through `POST /api/tasks/bulk`, their Undo,
 * selection and the `X` / `D` / `Esc` shortcuts. Pure helpers; `lib/task-actions-mixin.ts` wires them into pages.
 */
import {
  PERSONAL_SPACE,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  type TaskPriority,
  type TaskStatus,
} from '~/lib/tasks'

export type QuickTask = {
  id: string
  key: string
  projectId: string | null
  status: TaskStatus
  priority: TaskPriority
  position: number
  dueDate: string | null
  completedAt?: string | null
  recurrence?: unknown
  /** While Waiting (Stage 12A): why and until when. */
  waiting?: { reason: string | null; until: string | null; since?: string | null } | null
}

/** What a bulk update may change (`assigneeIds` only for tasks of one project). */
export type BulkPatch = {
  status?: TaskStatus
  priority?: TaskPriority
  dueDate?: string | null
  assigneeIds?: string[]
  /** With `status: 'waiting'` (Stage 12A). */
  waitingReason?: string | null
  waitingUntil?: string | null
}

export type BulkAction = 'update' | 'delete' | 'restore'

export type BulkItem = {
  projectId: string
  taskId: string
  patch?: BulkPatch & { position?: number }
  /** Undo: only while the task is still as the earlier write left it. */
  expectUpdatedAt?: string
}

export type BulkResult<T> =
  | { projectId: string; taskId: string; ok: true; task: T | null; updatedAt?: string }
  | { projectId: string; taskId: string; ok: false; error: { statusCode: number; code: string; message: string } }

/** The most tasks one bulk request takes (the server refuses more); larger selections are sent in chunks. */
export const TASK_BULK_MAX = 100

/** `items` in requests of at most `size`. */
export function chunkItems<T>(items: readonly T[], size = TASK_BULK_MAX): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
  return chunks
}

/** How long the Undo toast stays. */
export const UNDO_MS = 5000

/** The status a tap on the Done checkbox sets: Done, or Todo when the task is already Done (not its old status). */
export function doneToggleStatus(task: Pick<QuickTask, 'status'>): TaskStatus {
  return task.status === 'done' ? 'todo' : 'done'
}

/** A bulk item for a task, in its own space (`personal` for a personal task). */
export function bulkItem(task: Pick<QuickTask, 'id' | 'projectId'>): BulkItem {
  return { projectId: task.projectId ?? PERSONAL_SPACE, taskId: task.id }
}

/** The task as it will look after `patch`, for the optimistic update (assignees wait for the server). */
export function optimisticTask<T extends QuickTask>(task: T, patch: BulkPatch, now = new Date()): T {
  const next = { ...task }
  if (patch.priority) next.priority = patch.priority
  if (patch.dueDate !== undefined) next.dueDate = patch.dueDate
  if (patch.status && patch.status !== task.status) {
    next.status = patch.status
    next.completedAt = patch.status === 'done' ? now.toISOString() : null
    // The server puts it at the end of its new column.
    next.position = Number.MAX_SAFE_INTEGER
    next.waiting =
      patch.status === 'waiting'
        ? { reason: patch.waitingReason ?? null, until: patch.waitingUntil ?? null, since: now.toISOString() }
        : null
  }
  return next
}

/**
 * The bulk request that undoes an update of `before` (the tasks as they were). Status goes back to the exact
 * position, priority and due date to their old values; each item carries `expectUpdatedAt` (the task's write time
 * after the update, from `updatedAt`), so the server skips a task anyone changed since. Assignees are not undone
 * (null: no undo).
 */
export function undoUpdateItems(
  before: readonly QuickTask[],
  patch: BulkPatch,
  updatedAt: ReadonlyMap<string, string>
): BulkItem[] | null {
  if (patch.assigneeIds) return null
  return before.map((task) => {
    const undo: NonNullable<BulkItem['patch']> = {}
    if (patch.status && patch.status !== task.status) {
      undo.status = task.status
      undo.position = task.position
      // Back into Waiting with what it waited on (leaving cleared it).
      if (task.status === 'waiting' && task.waiting) {
        undo.waitingReason = task.waiting.reason
        undo.waitingUntil = task.waiting.until
      }
    }
    if (patch.priority && patch.priority !== task.priority) undo.priority = task.priority
    if (patch.dueDate !== undefined && patch.dueDate !== task.dueDate) undo.dueDate = task.dueDate
    const stamp = updatedAt.get(task.id)
    return { ...bulkItem(task), patch: undo, ...(stamp ? { expectUpdatedAt: stamp } : {}) }
  })
}

/** Restores that undo a delete, each only while the task is still in the state that delete left (`updatedAt`). */
export function undoDeleteItems(before: readonly QuickTask[], updatedAt: ReadonlyMap<string, string>): BulkItem[] {
  return before.map((task) => {
    const stamp = updatedAt.get(task.id)
    return { ...bulkItem(task), ...(stamp ? { expectUpdatedAt: stamp } : {}) }
  })
}

/** Undo items with something left to change (a task already in the target status needs none). */
export function effectiveUndoItems(items: readonly BulkItem[]): BulkItem[] {
  return items.filter((item) => Object.keys(item.patch ?? {}).some((key) => key !== 'position'))
}

/** A bulk chunk whose request got no usable answer (no response, a server error): it may or may not have committed. */
export const UNKNOWN_OUTCOME = 'UNKNOWN_OUTCOME'

/**
 * Splits per-item results into the tasks that changed, the ones the server refused (with the first error message)
 * and the ones whose outcome is unknown (their request got no usable answer).
 */
export function bulkOutcome<T>(results: readonly BulkResult<T>[]): {
  ok: { taskId: string; task: T | null }[]
  failed: { taskId: string; statusCode: number; code: string; message: string }[]
  unknown: string[]
  message: string
} {
  const ok: { taskId: string; task: T | null }[] = []
  const failed: { taskId: string; statusCode: number; code: string; message: string }[] = []
  const unknown: string[] = []
  for (const result of results) {
    if (result.ok) ok.push({ taskId: result.taskId, task: result.task })
    // No usable answer, or the server failed after the write may have committed (5xx): outcome unknown.
    else if (result.error.code === UNKNOWN_OUTCOME || result.error.statusCode >= 500) unknown.push(result.taskId)
    else {
      failed.push({
        taskId: result.taskId,
        statusCode: result.error.statusCode,
        code: result.error.code,
        message: result.error.message,
      })
    }
  }
  const message = failed.length
    ? `${failed.length === 1 ? '1 task was' : `${failed.length} tasks were`} not changed: ${failed[0]!.message}`
    : ''
  return { ok, failed, unknown, message }
}

function subject(tasks: readonly Pick<QuickTask, 'key'>[]): string {
  return tasks.length === 1 ? tasks[0]!.key : `${tasks.length} tasks`
}

/** The toast after a change, e.g. "VEER-3 marked done", "3 tasks moved to Review", "VEER-3 deleted". */
export function changeMessage(action: BulkAction, tasks: readonly QuickTask[], patch: BulkPatch = {}): string {
  const who = subject(tasks)
  if (action === 'delete') return `${who} deleted`
  if (action === 'restore') return `${who} restored`
  if (patch.status === 'done') {
    const repeats = tasks.some((task) => task.recurrence && task.status !== 'done')
    return `${who} marked done${repeats ? '. Next occurrence created' : ''}`
  }
  if (patch.status) return `${who} moved to ${TASK_STATUS_LABELS[patch.status]}`
  if (patch.priority) return `${who}: priority ${TASK_PRIORITY_LABELS[patch.priority]}`
  if (patch.dueDate !== undefined) return `${who}: ${patch.dueDate ? 'due date set' : 'due date cleared'}`
  if (patch.assigneeIds) return `${who}: ${patch.assigneeIds.length ? 'assignees set' : 'unassigned'}`
  return `${who} updated`
}

/** `id` added to or removed from the selection. */
export function toggleSelected(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]
}

/** The selection without tasks that are no longer shown. */
export function pruneSelection(selected: readonly string[], tasks: readonly { id: string }[]): string[] {
  const shown = new Set(tasks.map((task) => task.id))
  return selected.filter((id) => shown.has(id))
}

/** The one project every task is in, or null (several projects, or a personal task). */
export function singleProjectId(tasks: readonly Pick<QuickTask, 'projectId'>[]): string | null {
  const ids = new Set(tasks.map((task) => task.projectId))
  if (ids.size !== 1) return null
  return [...ids][0] ?? null
}

/** Calendar date `days` after `today` (`YYYY-MM-DD`, read as a calendar date). */
export function addDays(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Due date quick picks: Today, Tomorrow, and Next week (the next Monday). */
export function dueQuickPicks(today: string): { value: string; label: string }[] {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
  const toMonday = (8 - weekday) % 7 || 7
  return [
    { value: today, label: 'Today' },
    { value: addDays(today, 1), label: 'Tomorrow' },
    { value: addDays(today, toMonday), label: 'Next week' },
  ]
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean } | null
  const tag = element?.tagName?.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(element?.isContentEditable)
}

export type TaskShortcut = 'select' | 'done' | 'clear'

/** `X` (select), `D` (done) or `Esc` (clear selection) without modifiers, outside fields; null otherwise. */
export function taskShortcut(event: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  defaultPrevented?: boolean
  target: EventTarget | null
}): TaskShortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented) return null
  if (isTypingTarget(event.target)) return null
  if (event.key === 'x' || event.key === 'X') return 'select'
  if (event.key === 'd' || event.key === 'D') return 'done'
  if (event.key === 'Escape') return 'clear'
  return null
}
