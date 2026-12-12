/**
 * Pure helpers of the one Tasks page (Stage 11): the list request a view state asks for, how the list is grouped, and
 * where the old Tasks URLs go.
 */
import { groupTasksByDue } from '~/lib/task-due'
import { focusGroups, type FocusTask } from '~/lib/task-focus'
import { ASSIGNEE_FILTER_MINE, listFiltersFromState, PROJECT_FILTER_NONE, type ViewState } from '~/lib/task-view-config'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { groupTasksByLabel, groupTasksByProject, groupTasksByStatus, type TaskGroup } from '~/lib/tasks-view'

/** Rows per page of the list. */
export const TASK_PAGE_SIZE = 100

/**
 * The most tasks the Board and People layouts load at once. Their columns count what is loaded, so they read the
 * whole list (in pages the API accepts) instead of one page sorted by update, which left tasks out of their columns.
 */
export const BOARD_TASK_LIMIT = 2000

/** How many tasks a layout loads before Load more: the whole list (up to a cap) for column layouts. */
export function taskLoadMinimum(layout: string | undefined, group?: string): number {
  // My focus (Stage 12E) counts and groups every open task of yours, like the boards.
  if (layout === 'list' && group === 'focus') return BOARD_TASK_LIMIT
  return layout === 'board' || layout === 'people' ? BOARD_TASK_LIMIT : TASK_PAGE_SIZE
}

/** The `/api/tasks/list` query for a view state. */
export function taskListQuery(
  state: ViewState,
  options: { offset?: number; limit?: number; today: string; q?: string; people?: boolean }
): Record<string, string> {
  const query: Record<string, string> = {
    ...listFiltersFromState(state),
    sort: state.sort || 'updated',
    today: options.today,
    limit: String(options.limit ?? TASK_PAGE_SIZE),
    offset: String(options.offset ?? 0),
  }
  // Boards show recently done tasks in their Done column (each project's retention); the server keeps them for `board`.
  if (state.layout === 'board' || state.layout === 'people') query.board = '1'
  if (options.q && options.q.trim().length >= 2) query.q = options.q.trim()
  if (options.people || state.layout === 'people') query.people = '1'
  return query
}

/** What changes the request (so a change of only these keys re-groups without loading). */
export function listQueryKey(state: ViewState, q = ''): string {
  return JSON.stringify(taskListQuery(state, { today: '', q }))
}

type GroupableTask = {
  id: string
  projectId: string | null
  status: string
  number: number
  dueDate?: string | null
  labels?: { id: string; name: string; color: string }[]
  assignees?: { id: string; name: string }[]
  area?: { id: string; name: string } | null
}

type ProjectRef = { id: string; name: string; isWorkspace?: boolean; isPersonal?: boolean }

/**
 * The list's groups for a view's `group`. `mine`: "Assigned to you" (project tasks) then "Personal"; `assignee`: one
 * group per person (a task with two assignees in both), "Unassigned" last, personal tasks under "Personal"; `none`:
 * one group without a title.
 */
export function groupTasksForView<T extends GroupableTask>(
  tasks: readonly T[],
  group: string,
  projects: readonly ProjectRef[],
  today: string,
  options: {
    assignee?: string
    assigneeName?: string
    /** Area names in lane order (Stage 12G), for `area` grouping; others follow by name. */
    areaOrder?: readonly string[]
  } = {}
): TaskGroup<T>[] {
  const realProjects = projects.filter((project) => !project.isPersonal)
  switch (group) {
    case 'mine': {
      const label = mineGroupLabel(options.assignee ?? ASSIGNEE_FILTER_MINE, options.assigneeName)
      const groups = [
        { id: 'assigned', label, tasks: tasks.filter((task) => task.projectId !== null) },
        { id: PERSONAL_SPACE, label: 'Personal', tasks: tasks.filter((task) => task.projectId === null) },
      ]
      return groups.filter((g) => g.tasks.length > 0)
    }
    case 'focus':
      // My focus renders its own sections (TaskFocusView); this is their order for the arrow keys and the modal.
      return focusGroups(tasks as unknown as (T & FocusTask)[]).map(({ id, label, tasks: list }) => ({
        id,
        label,
        tasks: list as T[],
      }))
    case 'project':
      return groupTasksByProject(tasks, realProjects)
    case 'status':
      return groupTasksByStatus(tasks)
    case 'due':
      return groupTasksByDue(tasks as unknown as (T & { dueDate: string | null })[], today) as TaskGroup<T>[]
    case 'label':
      return groupTasksByLabel([...tasks]).map(({ id, label, tasks: list }) => ({ id, label, tasks: list }))
    case 'assignee': {
      const byPerson = new Map<string, TaskGroup<T>>()
      const unassigned: T[] = []
      const personal: T[] = []
      for (const task of tasks) {
        if (task.projectId === null) personal.push(task)
        else if (!task.assignees?.length) unassigned.push(task)
        for (const person of task.projectId === null ? [] : (task.assignees ?? [])) {
          const entry = byPerson.get(person.id) ?? { id: person.id, label: person.name, tasks: [] }
          entry.tasks.push(task)
          byPerson.set(person.id, entry)
        }
      }
      const groups = [...byPerson.values()].sort((a, b) => a.label.localeCompare(b.label))
      if (unassigned.length) groups.push({ id: 'none', label: 'Unassigned', tasks: unassigned })
      if (personal.length) groups.push({ id: PERSONAL_SPACE, label: 'Personal', tasks: personal })
      return groups
    }
    case 'area':
      return groupTasksByArea(tasks, options.areaOrder ?? [])
    default:
      return tasks.length ? [{ id: 'all', label: '', tasks: [...tasks] }] : []
  }
}

/**
 * Stage 12G: one group per area name (ignoring case, so default areas of several projects line up), in `areaOrder`
 * first, then by name; "No area" last. A group's id is the lowercased name (`none` for no area).
 */
export function groupTasksByArea<T extends { area?: { id: string; name: string } | null }>(
  tasks: readonly T[],
  areaOrder: readonly string[] = []
): TaskGroup<T>[] {
  const byName = new Map<string, TaskGroup<T>>()
  const none: T[] = []
  for (const task of tasks) {
    if (!task.area) {
      none.push(task)
      continue
    }
    const key = task.area.name.toLowerCase()
    const group = byName.get(key) ?? { id: `area:${key}`, label: task.area.name, tasks: [] }
    group.tasks.push(task)
    byName.set(key, group)
  }
  const rank = new Map(areaOrder.map((name, index) => [name.toLowerCase(), index]))
  const groups = [...byName.entries()]
    .sort(([a, ga], [b, gb]) => {
      const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER
      const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER
      return ra - rb || ga.label.localeCompare(gb.label)
    })
    .map(([, group]) => group)
  if (none.length) groups.push({ id: 'none', label: 'No area', tasks: none })
  return groups
}

/**
 * The title of the project tasks' group in `mine` grouping, by the assignee filter: "Assigned to you" only when the
 * list shows the viewer's tasks.
 */
export function mineGroupLabel(assignee: string, assigneeName = ''): string {
  if (assignee === ASSIGNEE_FILTER_MINE) return 'Assigned to you'
  if (assignee === 'none') return 'Unassigned'
  if (assignee && !assignee.includes(',') && assigneeName) return `Assigned to ${assigneeName}`
  return 'Project tasks'
}

/** The name a project filter value shows: Personal, No project, a project's name, or "Any project". */
export function projectFilterLabel(value: string, projects: readonly ProjectRef[]): string {
  if (!value) return 'Any project'
  if (value === PERSONAL_SPACE) return 'Personal'
  if (value === PROJECT_FILTER_NONE) return 'No project'
  return projects.find((project) => project.id === value)?.name ?? 'Project'
}

// Old URLs (before Stage 11) ------------------------------------------------------------------------------------

/** Query keys of the old project board (`/tasks` in one project), All projects and My tasks pages. */
const LEGACY_PROJECT_KEYS = [
  'layout',
  'assignee',
  'type',
  'priority',
  'epic',
  'due',
  'labels',
  'group',
  'scale',
  'lanes',
]

function pick(query: Record<string, unknown>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of keys) {
    const value = query[key]
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/** An old `assignee` value in the new filter: `me` → `mine`, `anyone` → no filter. */
function legacyAssignee(value: string): string {
  if (value === 'me') return 'mine'
  if (value === 'anyone') return ''
  return value
}

/** Query keys of the old All projects page (`/tasks` while All projects was active). */
const LEGACY_ALL_KEYS = ['layout', 'assignee', 'type', 'priority', 'due', 'scale', 'lanes']

/**
 * Where an old Tasks URL goes now, or null when it is not an old one. `activeProjectId` is the dashboard's single
 * active project: the old `/tasks` showed that project's board; `'all'` when All projects was active, where the old
 * `/tasks` was the All projects page.
 *
 * - `/tasks/mine?…` → My tasks with its filters (`assignee=me` is My tasks' own default);
 * - `/tasks/personal?…` → All tasks filtered to Personal with the old board's filters and layout (it was the project
 *   board page on the personal space; `new=1` kept);
 * - `/tasks?<old project keys>` without `view`/`project` → All tasks filtered to the active project, any status;
 * - the same in All projects (`activeProjectId` `'all'`) → All tasks with the old page's filters;
 * - `/tasks?view=<id>` and `/tasks` keep working as they are.
 */
export function legacyTasksLocation(
  path: string,
  query: Record<string, unknown>,
  activeProjectId: string | null
): { path: string; query: Record<string, string> } | null {
  if (path === '/tasks/mine' || path === '/tasks/mine/') {
    const view = typeof query.view === 'string' && query.view ? query.view : 'my'
    const next: Record<string, string> = { view }
    const kept = pick(query, ['project', 'status', 'type', 'due', 'group', 'layout', 'scale', 'lanes'])
    Object.assign(next, kept)
    // An explicit assignee is kept (`me` as `mine`): My tasks may have been adjusted to show anyone.
    if (typeof query.assignee === 'string') next.assignee = legacyAssignee(query.assignee)
    if (query.new === '1') next.new = '1'
    return { path: '/tasks', query: next }
  }
  if (path === '/tasks/personal' || path === '/tasks/personal/') {
    const next = boardLocation(PERSONAL_SPACE, pick(query, LEGACY_PROJECT_KEYS))
    if (query.new === '1') next.new = '1'
    return { path: '/tasks', query: next }
  }
  if (path === '/tasks' || path === '/tasks/') {
    if (typeof query.view === 'string' || typeof query.project === 'string') return null
    if (activeProjectId === 'all') {
      const old = pick(query, LEGACY_ALL_KEYS)
      if (!Object.keys(old).length) return null
      // The old All projects page showed any status.
      const next: Record<string, string> = { view: 'all', status: '', ...old }
      if (old.assignee !== undefined) next.assignee = legacyAssignee(old.assignee)
      return { path: '/tasks', query: next }
    }
    const old = pick(query, LEGACY_PROJECT_KEYS)
    if (!Object.keys(old).length || !activeProjectId) return null
    return { path: '/tasks', query: boardLocation(activeProjectId, old) }
  }
  return null
}

/** An old board page (a project's, or the personal one) as All tasks filtered to that space, any status. */
function boardLocation(space: string, old: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = { view: 'all', project: space, status: '', ...old }
  if (old.assignee !== undefined) next.assignee = legacyAssignee(old.assignee)
  // The old board page grouped the list by label or not at all (no `group` was its ungrouped list), never by project.
  if (old.group !== 'label') next.group = 'none'
  if (old.layout === undefined) next.layout = 'board'
  return next
}
