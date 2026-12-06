/**
 * Pure helpers for the Tasks pages: the filter query string of `/tasks`, board columns, drag anchors,
 * list sorting and the `N` quick-create shortcut.
 */
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from '~/lib/tasks'

export type TaskFilters = {
  view: 'board' | 'list'
  /** '' (anyone), 'me', 'none' (unassigned) or a user id */
  assignee: string
  type: TaskType | ''
  priority: TaskPriority | ''
  /** '' (any), 'none' (no epic) or an epic id */
  epic: string
}

function stringParam(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | '' {
  const text = stringParam(value)
  return (allowed as readonly string[]).includes(text) ? (text as T) : ''
}

export function parseTaskFilters(query: Record<string, unknown>): TaskFilters {
  return {
    view: stringParam(query.view) === 'list' ? 'list' : 'board',
    assignee: stringParam(query.assignee).slice(0, 200),
    type: oneOf(query.type, TASK_TYPES),
    priority: oneOf(query.priority, TASK_PRIORITIES),
    epic: stringParam(query.epic).slice(0, 200),
  }
}

/** The `/tasks` query for these filters; defaults are left out. */
export function taskFiltersToQuery(filters: TaskFilters): Record<string, string> {
  const query: Record<string, string> = {}
  if (filters.view === 'list') query.view = 'list'
  if (filters.assignee) query.assignee = filters.assignee
  if (filters.type) query.type = filters.type
  if (filters.priority) query.priority = filters.priority
  if (filters.epic) query.epic = filters.epic
  return query
}

/** Query for `GET /api/tasks/projects/:projectId`; the board leaves out Done tasks past retention. */
export function taskListParams(filters: TaskFilters): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters.assignee) params.assignee = filters.assignee
  if (filters.type) params.type = filters.type
  if (filters.priority) params.priority = filters.priority
  if (filters.epic) params.epic = filters.epic
  if (filters.view === 'board') params.board = '1'
  return params
}

export function groupBoardColumns<T extends { status: TaskStatus; position: number }>(
  tasks: T[]
): Record<TaskStatus, T[]> {
  const columns = Object.fromEntries(TASK_STATUSES.map((status) => [status, [] as T[]])) as Record<TaskStatus, T[]>
  for (const task of tasks) columns[task.status]?.push(task)
  for (const status of TASK_STATUSES) columns[status].sort((a, b) => a.position - b.position)
  return columns
}

/**
 * Neighbours to send with a move, from the target column after the drop (moved card at `index`):
 * the card above, else the card below. The server places the card right below `beforeId`.
 */
export function moveAnchors(
  column: { id: string }[],
  index: number
): { beforeId: string | null; afterId: string | null } {
  const above = index > 0 ? column[index - 1] : undefined
  if (above) return { beforeId: above.id, afterId: null }
  const below = column[index + 1]
  return { beforeId: null, afterId: below ? below.id : null }
}

export type TaskSortKey = 'key' | 'title' | 'type' | 'status' | 'priority' | 'updatedAt'

type SortableTask = {
  number: number
  title: string
  type: string
  status: string
  priority: string
  updatedAt: string
}

function sortValue(task: SortableTask, key: TaskSortKey): number | string {
  switch (key) {
    case 'key':
      return task.number
    case 'type':
      return (TASK_TYPES as readonly string[]).indexOf(task.type)
    case 'status':
      return (TASK_STATUSES as readonly string[]).indexOf(task.status)
    case 'priority':
      return (TASK_PRIORITIES as readonly string[]).indexOf(task.priority)
    case 'updatedAt':
      return task.updatedAt
    default:
      return task.title
  }
}

export function sortTasks<T extends SortableTask>(
  tasks: readonly T[],
  key: TaskSortKey,
  direction: 'asc' | 'desc'
): T[] {
  const sign = direction === 'desc' ? -1 : 1
  return [...tasks].sort((a, b) => {
    const left = sortValue(a, key)
    const right = sortValue(b, key)
    const order =
      typeof left === 'string' && typeof right === 'string'
        ? left.localeCompare(right)
        : (left as number) - (right as number)
    return order * sign || a.number - b.number
  })
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as {
    tagName?: string
    isContentEditable?: boolean
    closest?: (...selectors: string[]) => unknown
  }
  const tagName = element.tagName?.toUpperCase()
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') return true
  if (element.isContentEditable) return true
  return typeof element.closest === 'function' && Boolean(element.closest('[contenteditable="true"]'))
}

/** `N` without modifiers, outside any field the user is typing in. */
export function isQuickCreateKey(event: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  defaultPrevented?: boolean
  target: EventTarget | null
}): boolean {
  if (event.key !== 'n' && event.key !== 'N') return false
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented) return false
  return !isTypingTarget(event.target)
}

type TaskDraft = { title: string; description: string }

/**
 * Drafts after a save or refetch returns `next`: a field the user has not touched since `previous`
 * (the task as last stored) takes the new value; a field they changed meanwhile keeps their text.
 */
export function mergeTaskDrafts(draft: TaskDraft, previous: TaskDraft, next: TaskDraft): TaskDraft {
  return {
    title: draft.title === previous.title ? next.title : draft.title,
    description: draft.description === previous.description ? next.description : draft.description,
  }
}

/** One text field's saves: the value of the request in flight and the newest value waiting for it. */
export type FieldSave = { sending: string | null; queued: string | null }

/**
 * What to do when a field is committed (blur, Enter). The draft is compared with the newest value
 * already intended (queued, else in flight, else stored); while a request is in flight the draft waits
 * as the queued value, so saves of one field never overlap and the last one wins.
 */
export function planFieldSave(
  state: FieldSave,
  draft: string,
  stored: string
): { state: FieldSave; send: string | null } {
  const intended = state.queued ?? state.sending ?? stored
  if (draft === intended) return { state, send: null }
  if (state.sending !== null) return { state: { ...state, queued: draft }, send: null }
  return { state: { sending: draft, queued: null }, send: draft }
}

/** After a field's request settles (either way): send the queued value next, if any. */
export function finishFieldSave(state: FieldSave): { state: FieldSave; send: string | null } {
  if (state.queued !== null) return { state: { sending: state.queued, queued: null }, send: state.queued }
  return { state: { sending: null, queued: null }, send: null }
}

/** A draft takes the saved value only while it still holds what the request sent. */
export function reconcileDraftField(draft: string, sent: string, saved: string): string {
  return draft === sent ? saved : draft
}
