/**
 * Task dependencies (Stage 12A): a task "needs" other tasks done first and "unlocks" the tasks that need it. Ready and
 * Blocked are computed from the statuses, never stored. Shared by the server (DTOs, filters) and the page (chips,
 * the completion toast). Plan: `docs/plans/2026-12-12-task-planning/stage-12a-dependencies.md`.
 */
import type { TaskStatus } from '~/lib/tasks'

/** `ready`: To do with nothing open in the way; `blocked`: To do or Backlog needing an open task; else null. */
export type TaskReadiness = 'ready' | 'blocked' | null

export const TASK_READINESS_FILTERS = ['ready', 'blocked'] as const
export type TaskReadinessFilter = (typeof TASK_READINESS_FILTERS)[number]

export const TASK_READINESS_LABELS: Record<TaskReadinessFilter, string> = { ready: 'Ready', blocked: 'Blocked' }

/** Needs one task may have at once. */
export const TASK_NEEDS_MAX = 50

/** Changes one `POST /api/tasks/dependencies` (and `set_task_dependencies`) may carry. */
export const TASK_DEPENDENCY_CHANGES_MAX = 100

/** A linked task as a task response lists it. */
export type TaskDependencyRef = {
  id: string
  key: string
  title: string
  status: TaskStatus
  projectId: string | null
  /** The linked task's own readiness (an unlocked task that became Ready after a completion, for the toast). */
  readiness: TaskReadiness
}

/** Statuses a need is "open" in (it still blocks): anything but Done. */
export function isOpenStatus(status: string): boolean {
  return status !== 'done'
}

/**
 * Readiness of a task from its status and how many of its needs are still open (live and not Done). A Backlog task
 * without open needs is not Ready (nobody planned it); one with open needs is Blocked.
 */
export function readinessOf(status: string, openNeeds: number): TaskReadiness {
  if (status === 'todo') return openNeeds > 0 ? 'blocked' : 'ready'
  if (status === 'backlog') return openNeeds > 0 ? 'blocked' : null
  return null
}

/** The slice of a task the chips read. */
export type DependencyChipTask = {
  readiness: TaskReadiness
  needs: Pick<TaskDependencyRef, 'key' | 'status'>[]
  unlocks: Pick<TaskDependencyRef, 'status'>[]
  needsHidden: number
}

/**
 * The dependency chip of a row or card: "Ready · unlocks 2", "Ready", "Needs VEER-3 +1", "Needs a hidden task";
 * null when the task is neither Ready nor Blocked.
 */
export function dependencyChip(task: DependencyChipTask): { kind: 'ready' | 'blocked'; text: string } | null {
  if (task.readiness === 'ready') {
    const unlocks = task.unlocks.filter((ref) => isOpenStatus(ref.status)).length
    return { kind: 'ready', text: unlocks ? `Ready · unlocks ${unlocks}` : 'Ready' }
  }
  if (task.readiness === 'blocked') {
    const open = task.needs.filter((ref) => isOpenStatus(ref.status))
    const total = open.length + task.needsHidden
    if (!open.length) return { kind: 'blocked', text: total > 1 ? `Needs ${total} tasks` : 'Needs a hidden task' }
    return { kind: 'blocked', text: `Needs ${open[0]!.key}${total > 1 ? ` +${total - 1}` : ''}` }
  }
  return null
}

/** Tasks a completion made Ready: the completed task's unlocks that are Ready now (they needed it while it was open). */
export function nowReady(completed: { status: string; unlocks: TaskDependencyRef[] }): TaskDependencyRef[] {
  if (completed.status !== 'done') return []
  return completed.unlocks.filter((ref) => ref.readiness === 'ready')
}

/** The completion toast: "VEER-3 done · VEER-4, VEER-5 now ready". */
export function completionMessage(completed: { key: string; status: string; unlocks: TaskDependencyRef[] }): string {
  const ready = nowReady(completed)
  return ready.length
    ? `${completed.key} done · ${ready.map((ref) => ref.key).join(', ')} now ready`
    : `${completed.key} done`
}

/** The Waiting chip: "Replacement parts · back 18 Dec" (reason cut near 28 characters), or "Waiting". */
export function waitingChipText(
  waiting: { reason: string | null; until: string | null } | null,
  formatDate: (date: string) => string
): string {
  if (!waiting) return 'Waiting'
  const reason = waiting.reason ? cutReason(waiting.reason) : 'Waiting'
  return waiting.until ? `${reason} · back ${formatDate(waiting.until)}` : reason
}

function cutReason(reason: string): string {
  if (reason.length <= 28) return reason
  const cut = reason.slice(0, 28)
  const space = cut.lastIndexOf(' ')
  return `${(space > 16 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** Quick picks of the Waiting dialog: dates `days` after today. */
export const WAITING_QUICK_PICKS = [
  { label: 'In 3 days', days: 3 },
  { label: 'In a week', days: 7 },
  { label: 'In 2 weeks', days: 14 },
] as const
