export const TASK_STATUSES = ['backlog', 'todo', 'in_progress', 'waiting', 'review', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

/** Longest reason a Waiting task may give (Stage 12A). */
export const TASK_WAITING_REASON_MAX = 200

export const TASK_TYPES = ['bug', 'story', 'task'] as const
export type TaskType = (typeof TASK_TYPES)[number]

export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In progress',
  waiting: 'Waiting',
  review: 'Review',
  done: 'Done',
}

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  bug: 'Bug',
  story: 'Story',
  task: 'Task',
}

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  none: 'No priority',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
}

export const EPIC_STATUSES = ['open', 'closed'] as const
export type EpicStatus = (typeof EPIC_STATUSES)[number]

export const EPIC_STATUS_LABELS: Record<EpicStatus, string> = {
  open: 'Open',
  closed: 'Closed',
}

/** Kinds of external link on a task: a plain URL today (T3 threads, PRs or drafts later). */
export const TASK_LINK_KINDS = ['url'] as const
export type TaskLinkKind = (typeof TASK_LINK_KINDS)[number]

export const TASK_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/

/** The space segment that stands for the caller's own personal tasks, in place of a project id. */
/** Longest task description, whether written whole or grown by `appendToDescription`. */
export const TASK_DESCRIPTION_MAX = 50_000
export const TASK_DESCRIPTION_TOO_LONG = `Description must be ${TASK_DESCRIPTION_MAX} characters or fewer`

export const PERSONAL_SPACE = 'personal'

/** Personal tasks show as `ME-12`; no project may use this key, so `ME-n` always means the caller's own task. */
export const PERSONAL_TASK_KEY = 'ME'

export function isReservedTaskKey(key: string): boolean {
  return key === PERSONAL_TASK_KEY
}

const POSITION_STEP = 1024

export function formatTaskKey(key: string, number: number): string {
  return `${key}-${number}`
}

/** Parses `KEY-N` (any case) into the uppercased key and the number; null for anything else. */
export function parseTaskRef(ref: string): { key: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]{1,9})-([1-9][0-9]*)$/.exec(ref.trim())
  if (!match) return null
  const number = Number(match[2])
  if (number > 2147483647) return null
  return { key: match[1]!.toUpperCase(), number }
}

/** Epics share the task counter and show as `KEY-E<n>`, e.g. `VEER-E12`. */
export function formatEpicKey(key: string, number: number): string {
  return `${key}-E${number}`
}

/** Parses `KEY-E<n>` (any case); null for anything else, including task keys. */
export function parseEpicRef(ref: string): { key: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]{1,9})-[Ee]([1-9][0-9]*)$/.exec(ref.trim())
  if (!match) return null
  const number = Number(match[2])
  if (number > 2147483647) return null
  return { key: match[1]!.toUpperCase(), number }
}

/** A default task key from a project name: its first 4 ASCII letters/digits, starting with a letter. */
export function deriveTaskKey(projectName: string): string {
  let key = projectName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4)
  if (!/^[A-Z]/.test(key)) key = `T${key}`
  key = key.padEnd(2, 'X')
  return isReservedTaskKey(key) ? `${key}X` : key
}

/** A sort position between two neighbours (null when there is none on that side). */
export function positionBetween(before: number | null, after: number | null): number {
  if (before === null && after === null) return POSITION_STEP
  if (after === null) return before! + POSITION_STEP
  if (before === null) return after - POSITION_STEP
  return (before + after) / 2
}

/** Whether two neighbours are too close to place a card between them without renumbering the column. */
export function needsRebalance(before: number | null, after: number | null): boolean {
  return before !== null && after !== null && after - before < 1e-6
}

/** People a move into a project may assign at once (Stage 11, `POST …/transfer` `assigneeIds`). */
export const TASK_MOVE_ASSIGNEES_MAX = 10
