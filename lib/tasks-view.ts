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
import { sortByDue, type DueFilter } from '~/lib/task-due'
import { todayInZone } from '~/lib/task-timeline'
import { applyViewQuery, defaultViewState } from '~/lib/task-views'

export type TaskFilters = {
  layout: 'board' | 'list' | 'timeline'
  /** '' (anyone), 'me', 'none' (unassigned) or a user id */
  assignee: string
  type: TaskType | ''
  priority: TaskPriority | ''
  /** '' (any), 'none' (no epic) or an epic id */
  epic: string
  /** '' (any) or a due bucket (`lib/task-due.ts`) */
  due: DueFilter | ''
  /** '' (any), 'none' (no labels) or sorted, comma-separated label ids (any of them) */
  labels: string
  /** The list layout's grouping; the board and timeline ignore it. */
  group: 'none' | 'label'
  /** Timeline scale and lanes. */
  scale: 'week' | 'month'
  lanes: 'epic' | 'assignee'
}

export function parseTaskFilters(query: Record<string, unknown>): TaskFilters {
  return applyViewQuery('project', defaultViewState('project'), query) as TaskFilters
}

/** `due` with the viewer's calendar date (`today`), which the server needs to tell overdue from today. */
export function dueParams(due: string, today: string = todayInZone()): Record<string, string> {
  return due ? { due, today } : {}
}

/** Query for `GET /api/tasks/projects/:projectId`; the board and timeline leave out Done tasks past retention. */
export function taskListParams(filters: TaskFilters, today?: string): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters.assignee) params.assignee = filters.assignee
  if (filters.type) params.type = filters.type
  if (filters.priority) params.priority = filters.priority
  if (filters.epic) params.epic = filters.epic
  Object.assign(params, dueParams(filters.due, today))
  if (filters.labels) params.labels = filters.labels
  if (filters.layout !== 'list') params.board = '1'
  return params
}

/**
 * The list grouped by label: one group per label some task carries, by name, then "No label" last. A task with
 * several labels is listed under each of them; tasks keep their order within a group.
 */
export function groupTasksByLabel<T extends { labels?: { id: string; name: string; color: string }[] }>(
  tasks: T[]
): { id: string; label: string; color: string | null; tasks: T[] }[] {
  const byId = new Map<string, { id: string; label: string; color: string | null; tasks: T[] }>()
  const unlabelled: T[] = []
  for (const task of tasks) {
    if (!task.labels?.length) unlabelled.push(task)
    for (const label of task.labels ?? []) {
      const group = byId.get(label.id) ?? { id: label.id, label: label.name, color: label.color, tasks: [] }
      group.tasks.push(task)
      byId.set(label.id, group)
    }
  }
  const groups = [...byId.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
  if (unlabelled.length) groups.push({ id: 'none', label: 'No label', color: null, tasks: unlabelled })
  return groups
}

export function groupBoardColumns<T extends { status: TaskStatus; position: number; number?: number }>(
  tasks: T[]
): Record<TaskStatus, T[]> {
  const columns = Object.fromEntries(TASK_STATUSES.map((status) => [status, [] as T[]])) as Record<TaskStatus, T[]>
  for (const task of tasks) columns[task.status]?.push(task)
  // Equal positions (a restore into a reused slot) order by number, as the server reads the column.
  for (const status of TASK_STATUSES) {
    columns[status].sort((a, b) => a.position - b.position || (a.number ?? 0) - (b.number ?? 0))
  }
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

/**
 * Board columns with moves still in flight applied: each card taken out of its column and put into the column it
 * was dropped in, right below `beforeId` (else above `afterId`, else at the end), as the server will place it.
 */
export function applyPendingMoves<T extends { id: string; status: TaskStatus }>(
  columns: Record<TaskStatus, T[]>,
  moves: Record<string, { status: TaskStatus; beforeId: string | null; afterId: string | null }>
): Record<TaskStatus, T[]> {
  const ids = Object.keys(moves)
  if (!ids.length) return columns
  const next = Object.fromEntries(TASK_STATUSES.map((status) => [status, [...columns[status]]])) as Record<
    TaskStatus,
    T[]
  >
  for (const id of ids) {
    const move = moves[id]!
    let card: T | undefined
    for (const status of TASK_STATUSES) {
      const index = next[status].findIndex((item) => item.id === id)
      if (index !== -1) card = next[status].splice(index, 1)[0]
    }
    if (!card) continue
    const column = next[move.status]
    const below = move.beforeId ? column.findIndex((item) => item.id === move.beforeId) : -1
    const above = move.afterId ? column.findIndex((item) => item.id === move.afterId) : -1
    const at = below !== -1 ? below + 1 : above !== -1 ? above : column.length
    column.splice(at, 0, { ...card, status: move.status })
  }
  return next
}

/**
 * Moves in flight after one of them got its answer. A move answered while an earlier one (in drop order) is still in
 * flight stays in the replay, marked `settled`, so the board keeps showing the cards in the order they were dropped;
 * settled moves leave only once nothing unsettled comes before them.
 */
export function settleMove<M extends { status: string; settled?: boolean }>(
  moves: Record<string, M>,
  id: string,
  outcome: 'answered' | 'dropped'
): Record<string, M> {
  const entries = Object.entries(moves)
  const next = entries
    .filter(([key]) => !(key === id && outcome === 'dropped'))
    .map(([key, move]) => [key, key === id ? { ...move, settled: true } : move] as [string, M])
  // Drop the leading run of settled moves.
  let start = 0
  while (start < next.length && next[start]![1].settled) start++
  return Object.fromEntries(next.slice(start))
}

export type TaskSortKey = 'key' | 'title' | 'type' | 'status' | 'priority' | 'updatedAt' | 'dueDate'

type SortableTask = {
  number: number
  title: string
  type: string
  status: string
  priority: string
  updatedAt: string
  dueDate?: string | null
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
  // Due dates: tasks without one stay last in both directions.
  if (key === 'dueDate') return sortByDue(tasks, direction)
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
  layout: 'board' | 'list' | 'timeline'
  assignee: 'me' | 'anyone' | 'none'
  /** '' (everything), a project id or `personal` */
  project: string
  status: TaskStatus | ''
  type: TaskType | ''
  due: DueFilter | ''
  group: 'project' | 'status' | 'due'
  scale: 'week' | 'month'
  lanes: 'project' | 'assignee'
}

const MY_TASKS_PAGE = 100

export function parseMyTaskFilters(query: Record<string, unknown>): MyTaskFilters {
  return applyViewQuery('mine', defaultViewState('mine'), query) as MyTaskFilters
}

/** Query for `GET /api/tasks/mine`, one page of 100 from `offset`. */
export function myTaskListParams(filters: MyTaskFilters, offset: number, today?: string): Record<string, string> {
  const params: Record<string, string> = { assignee: filters.assignee }
  if (filters.project) params.project = filters.project
  if (filters.status) params.status = filters.status
  if (filters.type) params.type = filters.type
  Object.assign(params, dueParams(filters.due, today))
  // The board leaves out Done tasks past each project's retention, like a project board.
  if (filters.layout === 'board') params.board = '1'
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

/**
 * Board columns across projects: every status, each ordered by project (personal tasks first, then `projects` in
 * order, then any other project) and by position inside a project, so each project's cards stay together.
 */
export function crossBoardColumns<
  T extends { status: TaskStatus; position: number; projectId: string | null; number: number },
>(tasks: readonly T[], projects: readonly { id: string }[]): Record<TaskStatus, T[]> {
  const rank = new Map(projects.map((project, index) => [project.id, index + 1]))
  const order = (task: T) => (task.projectId === null ? 0 : (rank.get(task.projectId) ?? projects.length + 1))
  const columns = Object.fromEntries(TASK_STATUSES.map((status) => [status, [] as T[]])) as Record<TaskStatus, T[]>
  for (const task of tasks) columns[task.status]?.push(task)
  for (const status of TASK_STATUSES) {
    columns[status].sort((a, b) => order(a) - order(b) || a.position - b.position || a.number - b.number)
  }
  return columns
}

/**
 * Neighbours for a move on the cross-project board (moved card at `index` of the target column after the drop): the
 * nearest card above of the same space, else the nearest below. Cards of other projects are skipped, so a drop never
 * names a task of another space and the card settles among its own project's cards.
 */
export function crossMoveAnchors(
  column: readonly { id: string; projectId: string | null }[],
  index: number
): { beforeId: string | null; afterId: string | null } {
  const moved = column[index]
  if (!moved) return { beforeId: null, afterId: null }
  const same = (task: { projectId: string | null }) => task.projectId === moved.projectId
  for (let i = index - 1; i >= 0; i--) if (same(column[i]!)) return { beforeId: column[i]!.id, afterId: null }
  for (let i = index + 1; i < column.length; i++)
    if (same(column[i]!)) return { beforeId: null, afterId: column[i]!.id }
  return { beforeId: null, afterId: null }
}

/** A short age for compact rows: `now`, `5m`, `3h`, `3d`, `2mo`, `1y`. */
export function shortAge(iso: string | null | undefined, now: Date = new Date()): string {
  const time = iso ? new Date(iso).getTime() : NaN
  if (Number.isNaN(time)) return ''
  const minutes = Math.max(0, Math.floor((now.getTime() - time) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo`
  return `${Math.floor(days / 365)}y`
}

type DropTask = { id: string; status: string; projectId: string | null }

/**
 * Whether a cross-project drop was made on a board that changed underneath the drag: the moved task is gone, left
 * its source column, or moved to another space (a transfer), or a neighbour it is placed against is gone, left the
 * target column or is in another space. Such a drop is dropped instead of undoing someone else's change.
 */
export function crossDropIsStale(params: {
  dragged: DropTask
  fromStatus: string
  toStatus: string
  anchors: { beforeId: string | null; afterId: string | null }
  live: (id: string) => DropTask | undefined
}): boolean {
  const { dragged, fromStatus, toStatus, anchors, live } = params
  const now = live(dragged.id)
  if (!now || now.status !== fromStatus || now.projectId !== dragged.projectId) return true
  return [anchors.beforeId, anchors.afterId].some((id) => {
    if (!id) return false
    const neighbour = live(id)
    return !neighbour || neighbour.status !== toStatus || neighbour.projectId !== dragged.projectId
  })
}
