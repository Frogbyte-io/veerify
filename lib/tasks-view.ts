/**
 * Pure helpers for the Tasks pages: the filter query string of `/tasks`, board columns, drag anchors,
 * list sorting and the `N` quick-create shortcut.
 */
import {
  PERSONAL_SPACE,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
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

/** My tasks (`/tasks/mine`): who, where, what and how it is grouped. */
export type MyTaskFilters = {
  assignee: 'me' | 'anyone' | 'none'
  /** '' (everything), a project id or `personal` */
  project: string
  status: TaskStatus | ''
  type: TaskType | ''
  group: 'project' | 'status'
}

const MY_TASKS_PAGE = 100

export function parseMyTaskFilters(query: Record<string, unknown>): MyTaskFilters {
  return {
    assignee: oneOf(query.assignee, ['me', 'anyone', 'none'] as const) || 'me',
    project: stringParam(query.project).slice(0, 200),
    status: oneOf(query.status, TASK_STATUSES),
    type: oneOf(query.type, TASK_TYPES),
    group: oneOf(query.group, ['project', 'status'] as const) || 'project',
  }
}

/** The `/tasks/mine` query for these filters; defaults (assigned to me, by project) are left out. */
export function myTaskFiltersToQuery(filters: MyTaskFilters): Record<string, string> {
  const query: Record<string, string> = {}
  if (filters.assignee !== 'me') query.assignee = filters.assignee
  if (filters.project) query.project = filters.project
  if (filters.status) query.status = filters.status
  if (filters.type) query.type = filters.type
  if (filters.group !== 'project') query.group = filters.group
  return query
}

/** Query for `GET /api/tasks/mine`, one page of 100 from `offset`. */
export function myTaskListParams(filters: MyTaskFilters, offset: number): Record<string, string> {
  const params: Record<string, string> = { assignee: filters.assignee }
  if (filters.project) params.project = filters.project
  if (filters.status) params.status = filters.status
  if (filters.type) params.type = filters.type
  params.limit = String(MY_TASKS_PAGE)
  params.offset = String(offset)
  return params
}

export type TaskGroup<T> = { id: string; label: string; tasks: T[] }

type ProjectLabelSource = { name: string; organizationId?: string | null; organizationName?: string | null }

/** A project's name, with its workspace when `projects` come from more than one workspace (told apart by id). */
export function projectLabelAmong(project: ProjectLabelSource, projects: readonly ProjectLabelSource[]): string {
  const workspaces = new Set(projects.map((item) => item.organizationId ?? item.organizationName ?? ''))
  return workspaces.size > 1 && project.organizationName
    ? `${project.name} · ${project.organizationName}`
    : project.name
}

/**
 * Tasks by project, in the order of `projects`, with personal tasks first; projects without tasks are left
 * out. Labels carry the workspace when the projects come from more than one.
 */
export function groupTasksByProject<T extends { projectId: string | null }>(
  tasks: readonly T[],
  projects: readonly { id: string; name: string; organizationId?: string | null; organizationName?: string | null }[]
): TaskGroup<T>[] {
  const groups: TaskGroup<T>[] = [
    { id: 'personal', label: 'Personal', tasks: tasks.filter((task) => task.projectId === null) },
    ...projects.map((project) => ({
      id: project.id,
      label: projectLabelAmong(project, projects),
      tasks: tasks.filter((task) => task.projectId === project.id),
    })),
  ]
  const known = new Set(projects.map((project) => project.id))
  const orphans = tasks.filter((task) => task.projectId !== null && !known.has(task.projectId))
  if (orphans.length) groups.push({ id: 'other', label: 'Other projects', tasks: orphans })
  return groups.filter((group) => group.tasks.length > 0)
}

/** Tasks by status, in board order; empty statuses are left out. */
export function groupTasksByStatus<T extends { status: string }>(tasks: readonly T[]): TaskGroup<T>[] {
  return TASK_STATUSES.map((status) => ({
    id: status,
    label: TASK_STATUS_LABELS[status],
    tasks: tasks.filter((task) => task.status === status),
  })).filter((group) => group.tasks.length > 0)
}

/** `existing` followed by the tasks of `next` it does not have yet (a page may overlap after edits). */
export function appendTasks<T extends { id: string }>(existing: readonly T[], next: readonly T[]): T[] {
  const seen = new Set(existing.map((task) => task.id))
  return [...existing, ...next.filter((task) => !seen.has(task.id))]
}

/** The most tasks the cross-project list endpoints return per request. */
export const MAX_TASK_PAGE = 500

/**
 * Re-reads a cross-project list from the top, as many tasks as are shown (at least `min`), in pages the API
 * accepts. A refresh then keeps everything Load more had added instead of cutting the list back to one page.
 */
export async function rereadTaskPages<T extends { id: string }, P>(
  fetchPage: (offset: number, limit: number) => Promise<{ tasks?: T[]; projects?: P[]; hasMore?: boolean }>,
  shown: number,
  min: number
): Promise<{ tasks: T[]; projects: P[]; hasMore: boolean }> {
  const want = Math.max(min, shown)
  let tasks: T[] = []
  let projects: P[] = []
  let hasMore = false
  do {
    const page = await fetchPage(tasks.length, Math.min(MAX_TASK_PAGE, want - tasks.length))
    if (!tasks.length) projects = page.projects || []
    const before = tasks.length
    tasks = appendTasks(tasks, page.tasks || [])
    hasMore = Boolean(page.hasMore)
    if (tasks.length === before) break
  } while (hasMore && tasks.length < want)
  return { tasks, projects, hasMore }
}

/**
 * The task page of a task from a cross-project list. A project task names its project, so the key is looked up
 * there even when it is in another workspace; a personal key always means the viewer's own task.
 */
export function taskHref(
  task: { key: string; projectId: string | null },
  from: string
): { path: string; query: Record<string, string> } {
  return {
    path: `/tasks/${task.key}`,
    query: task.projectId ? { project: task.projectId, from } : { from },
  }
}

/** Whether a task page's Back may return to `path`: the board, the Personal page or My tasks, with filters. */
export function isTasksViewPath(path: string): boolean {
  return /^\/tasks(\/(personal|mine))?(\?|$)/.test(path)
}

/**
 * Where a task page goes once its key is resolved (`found`: the task's current key and `projectId`, `personal`
 * for a personal task), or null to stay. It moves on when the key changed, or when the URL names a project the
 * task is no longer in (the same key can exist in another workspace). A project task reached under a new key
 * names its project; a personal one names none.
 */
export function resolvedTaskLocation(
  current: { key: string; query: Record<string, unknown> },
  found: { key: string; projectId: string }
): { path: string; query: Record<string, unknown> } | null {
  const named = typeof current.query.project === 'string' ? current.query.project : ''
  const wanted = found.projectId === PERSONAL_SPACE ? '' : found.projectId
  if (found.key === current.key && (!named || named === wanted)) return null
  const query = { ...current.query }
  if (wanted) query.project = wanted
  else delete query.project
  return { path: `/tasks/${found.key}`, query }
}
