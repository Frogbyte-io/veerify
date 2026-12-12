/**
 * The one kind of task view (Stage 11): what a view stores and how the Tasks page's state, its URL and a view relate.
 *
 * Same model as Stage 04 (`lib/task-views.ts`, the three scopes it replaces): the page keeps a flat state
 * (`ViewState`, the same keys as its URL query); a view's config is that state in the stored shape
 * (`TaskViewConfig`); the page shows `base` (the open view's config) overridden by every key its URL carries, so a
 * change that is not saved yet is a URL that differs from the view, and `''` in the URL clears a value the view set.
 * Which tasks show is set by the filters; "project" is one of them. Shared by the server (which canonicalises configs
 * on write and reads its list filters from the same fields) and the page.
 */
import { DUE_FILTERS } from '~/lib/task-due'
import { TASK_READINESS_FILTERS } from '~/lib/task-dependencies'
import { TIMELINE_SCALES } from '~/lib/task-timeline'
import { PERSONAL_SPACE, TASK_PRIORITIES, TASK_STATUSES, TASK_TYPES } from '~/lib/tasks'

export const TASK_VIEW_VISIBILITIES = ['private', 'workspace'] as const
export type TaskViewVisibility = (typeof TASK_VIEW_VISIBILITIES)[number]

export const TASK_VIEW_VISIBILITY_LABELS: Record<TaskViewVisibility, string> = {
  private: 'Only me',
  workspace: 'Everyone in the workspace',
}

export const TASK_VIEW_NAME_MAX = 60

/** `map` (Stage 12G) needs one project; without one the page offers a project picker. */
export const VIEW_LAYOUTS = ['list', 'board', 'people', 'timeline', 'map'] as const
export type ViewLayout = (typeof VIEW_LAYOUTS)[number]

/**
 * `mine`: "Assigned to you" and "Personal". `focus` (Stage 12E): My focus's Today / Now / Ready / Waiting / Blocked /
 * Backlog / Done this week. `area` (Stage 12G). Ignored by the boards; the timeline has lanes instead.
 */
export const VIEW_GROUPINGS = [
  'none',
  'mine',
  'project',
  'status',
  'due',
  'label',
  'assignee',
  'area',
  'focus',
] as const
export type ViewGrouping = (typeof VIEW_GROUPINGS)[number]

export const VIEW_SORTS = ['updated', 'created', 'due', 'priority', 'key'] as const
export type ViewSort = (typeof VIEW_SORTS)[number]

export const VIEW_LANES = ['project', 'assignee', 'epic'] as const

/** Project filter values besides a project id: `personal` (the caller's own tasks) and `none` (No project). */
export const PROJECT_FILTER_PERSONAL = PERSONAL_SPACE
export const PROJECT_FILTER_NONE = 'none'

/** Assignee filter: `mine` (assigned to me, plus my personal tasks), `''` anyone, `none` unassigned, or a user id. */
export const ASSIGNEE_FILTER_MINE = 'mine'

/** Status filter: `open` (not Done), `''` any, `done`, or one status (kept for views migrated from Stage 04). */
export const STATUS_FILTERS = ['open', 'done', ...TASK_STATUSES.filter((status) => status !== 'done')] as const

/** Ids a `labels` filter may hold at once (as Stage 08). */
export const VIEW_LABELS_MAX = 20

export type ViewState = Record<string, string>

export type TaskViewConfig = {
  layout: ViewLayout
  grouping: ViewGrouping
  sort: ViewSort
  filters: Record<string, string>
  properties: string[]
  /** The timeline's scale and lanes (URL keys `scale` and `lanes`), kept whatever the layout. */
  timeline: { scale: string; lanes: string }
}

/** Properties a view may list as shown. Stored for later layouts; no picker yet. */
export const VIEW_PROPERTIES = ['key', 'type', 'status', 'priority', 'updatedAt', 'epic', 'assignees'] as const

type Field = {
  key: string
  kind: 'layout' | 'grouping' | 'sort' | 'filter' | 'timeline'
  default: string
  /** Allowed values; absent means any text up to 200 characters (an id). */
  values?: readonly string[]
  /** Whether `''` (no filter) is allowed. */
  empty?: boolean
  /** Free values allowed next to `values` (an id). */
  free?: boolean
  /** A set of ids, comma separated: split, trimmed, de-duplicated and sorted; `exclusive` is only valid alone. */
  multi?: { max: number; exclusive?: string }
}

const FIELDS: Field[] = [
  { key: 'layout', kind: 'layout', default: 'list', values: VIEW_LAYOUTS },
  { key: 'group', kind: 'grouping', default: 'none', values: VIEW_GROUPINGS },
  { key: 'sort', kind: 'sort', default: 'updated', values: VIEW_SORTS },
  {
    key: 'project',
    kind: 'filter',
    default: '',
    empty: true,
    values: [PROJECT_FILTER_PERSONAL, PROJECT_FILTER_NONE],
    free: true,
  },
  { key: 'assignee', kind: 'filter', default: '', empty: true, values: [ASSIGNEE_FILTER_MINE, 'none'], free: true },
  { key: 'status', kind: 'filter', default: 'open', empty: true, values: STATUS_FILTERS },
  { key: 'labels', kind: 'filter', default: '', empty: true, multi: { max: VIEW_LABELS_MAX, exclusive: 'none' } },
  { key: 'type', kind: 'filter', default: '', empty: true, values: TASK_TYPES },
  { key: 'priority', kind: 'filter', default: '', empty: true, values: TASK_PRIORITIES },
  { key: 'due', kind: 'filter', default: '', empty: true, values: DUE_FILTERS },
  // Computed Ready / Blocked (Stage 12A).
  { key: 'readiness', kind: 'filter', default: '', empty: true, values: TASK_READINESS_FILTERS },
  // Stage 12G: an area id (matched by name across the projects in view) or `none`.
  { key: 'area', kind: 'filter', default: '', empty: true, values: ['none'], free: true },
  // An epic belongs to one project: it only applies while that project is the project filter.
  { key: 'epic', kind: 'filter', default: '', empty: true, free: true },
  { key: 'scale', kind: 'timeline', default: 'week', values: TIMELINE_SCALES },
  { key: 'lanes', kind: 'timeline', default: 'project', values: VIEW_LANES },
]

export const VIEW_KEYS = FIELDS.map((field) => field.key)

/**
 * How a view is shown rather than what it shows: the layout and the timeline's scale and lanes. Changing them is not
 * an unsaved change ("Filters changed / Save as view"); a view saved later still keeps them.
 */
export const DISPLAY_VIEW_KEYS: readonly string[] = FIELDS.filter(
  (field) => field.kind === 'layout' || field.kind === 'timeline'
).map((field) => field.key)

/** The changed keys that count as an unsaved change of the view (display keys left out). */
export function unsavedViewKeys(changedKeys: readonly string[]): string[] {
  return changedKeys.filter((key) => !DISPLAY_VIEW_KEYS.includes(key))
}

/** The built-in views every workspace has; their config can be adjusted per person and per workspace. */
export const BUILTIN_VIEW_KEYS = ['focus', 'my', 'all', 'waiting'] as const
export type BuiltinViewKey = (typeof BUILTIN_VIEW_KEYS)[number]

export const BUILTIN_VIEW_NAMES: Record<BuiltinViewKey, string> = {
  focus: 'My focus',
  my: 'My tasks',
  all: 'All tasks',
  waiting: 'Waiting',
}

export function isBuiltinViewKey(value: unknown): value is BuiltinViewKey {
  return typeof value === 'string' && (BUILTIN_VIEW_KEYS as readonly string[]).includes(value)
}

/** One project: a project id or No project (`none`); epics belong to one project. */
export function isSingleProjectFilter(value: string | undefined): value is string {
  return Boolean(value) && value !== PROJECT_FILTER_PERSONAL
}

/** A real project id (not any, Personal or No project). */
export function isProjectIdFilter(value: string | undefined): value is string {
  return Boolean(value) && value !== PROJECT_FILTER_PERSONAL && value !== PROJECT_FILTER_NONE
}

function normalizeSet(multi: NonNullable<Field['multi']>, raw: string): string | null {
  const ids = [...new Set(raw.split(',').map((id) => id.trim()))].filter(Boolean).sort()
  if (ids.length > multi.max || ids.some((id) => id.length > 100)) return null
  if (multi.exclusive && ids.includes(multi.exclusive) && ids.length > 1) return null
  return ids.join(',')
}

/** A field's value, or null when `raw` is not one it accepts. */
function normalize(field: Field, raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw === '') return field.empty ? '' : null
  if (field.multi) return normalizeSet(field.multi, raw)
  if (field.values && field.values.includes(raw)) return raw
  if (field.values && !field.free) return null
  const value = raw.trim()
  return value && value.length <= 200 && !value.includes(',') ? value : null
}

/** The ids of a set value (`''` → none). */
export function splitViewSet(value: string | undefined): string[] {
  return value ? value.split(',') : []
}

export function defaultViewState(): ViewState {
  return Object.fromEntries(FIELDS.map((field) => [field.key, field.default]))
}

function sourceValue(field: Field, source: Record<string, unknown>): unknown {
  const record = (key: string) =>
    (source[key] && typeof source[key] === 'object' ? source[key] : {}) as Record<string, unknown>
  if (field.kind === 'layout') return source.layout
  if (field.kind === 'grouping') return source.grouping
  if (field.kind === 'sort') return source.sort
  if (field.kind === 'timeline') return record('timeline')[field.key]
  return record('filters')[field.key]
}

/** The page state a stored config stands for; anything unknown or invalid takes the default. */
export function viewStateFromConfig(config: unknown): ViewState {
  const source = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
  const state: ViewState = {}
  for (const field of FIELDS) state[field.key] = normalize(field, sourceValue(field, source)) ?? field.default
  return state
}

/** The stored shape of a page state. */
export function viewConfigFromState(state: ViewState, properties: readonly string[] = []): TaskViewConfig {
  const canonical = viewStateFromConfig({
    layout: state.layout,
    grouping: state.group,
    sort: state.sort,
    filters: state,
    timeline: { scale: state.scale, lanes: state.lanes },
  })
  const filters: Record<string, string> = {}
  for (const field of FIELDS) if (field.kind === 'filter') filters[field.key] = canonical[field.key] ?? ''
  const known = new Set<string>(VIEW_PROPERTIES)
  return {
    layout: canonical.layout as ViewLayout,
    grouping: canonical.group as ViewGrouping,
    sort: canonical.sort as ViewSort,
    filters,
    properties: [...new Set(properties.filter((name) => known.has(name)))],
    timeline: { scale: canonical.scale!, lanes: canonical.lanes! },
  }
}

/** A config as stored: canonical, whatever was sent. */
export function parseViewConfig(raw: unknown): TaskViewConfig {
  const properties =
    raw && typeof raw === 'object' && Array.isArray((raw as { properties?: unknown }).properties)
      ? ((raw as { properties: unknown[] }).properties.filter((name) => typeof name === 'string') as string[])
      : []
  return viewConfigFromState(viewStateFromConfig(raw), properties)
}

/** `base` overridden by every key the URL carries (`''` too); a value the field does not accept keeps the base. */
export function applyViewQuery(base: ViewState, query: Record<string, unknown>): ViewState {
  const state: ViewState = {}
  for (const field of FIELDS) {
    const fallback = base[field.key] ?? field.default
    state[field.key] = field.key in query ? (normalize(field, query[field.key]) ?? fallback) : fallback
  }
  return state
}

/** Keys whose value differs from `base`, in field order. A view with none is unchanged. */
export function changedViewKeys(state: ViewState, base: ViewState): string[] {
  return VIEW_KEYS.filter((key) => (state[key] ?? '') !== (base[key] ?? ''))
}

/** The page URL query for `state` on top of `base`: `view` plus every changed key. */
export function viewQuery(state: ViewState, base: ViewState, viewId: string): Record<string, string> {
  const query: Record<string, string> = { view: viewId }
  for (const key of changedViewKeys(state, base)) query[key] = state[key] ?? ''
  return query
}

/** The code defaults of the built-in views (before anyone adjusts them). */
export function builtinViewConfig(key: BuiltinViewKey): TaskViewConfig {
  const state = defaultViewState()
  if (key === 'my') Object.assign(state, { assignee: ASSIGNEE_FILTER_MINE, group: 'mine' })
  // Stage 12E: the default of My tasks; groups by what to do next (`lib/task-focus.ts`).
  else if (key === 'focus') Object.assign(state, { assignee: ASSIGNEE_FILTER_MINE, group: 'focus' })
  // Stage 12A: everything Waiting in the workspace (rows show when each comes back), by due date.
  else if (key === 'waiting') Object.assign(state, { status: 'waiting', group: 'none', sort: 'due' })
  else Object.assign(state, { group: 'project' })
  return viewConfigFromState(state)
}

/**
 * The filters a view's state asks the task list for. `epic` only counts with one project filtered; grouping, sort and
 * layout are the page's business (sort is passed separately).
 */
export function listFiltersFromState(state: ViewState): Record<string, string> {
  const filters: Record<string, string> = {}
  for (const field of FIELDS) {
    if (field.kind !== 'filter') continue
    const value = state[field.key] ?? field.default
    if (field.key === 'epic' && !isSingleProjectFilter(state.project)) continue
    if (value !== '') filters[field.key] = value
  }
  // `''` is a choice for status (any), so it is sent as such.
  if ((state.status ?? '') === '') filters.status = 'any'
  return filters
}

/** Scopes of Stage 04's saved views (`task_view.scope` before Stage 11). */
export type LegacyViewScope = 'project' | 'all' | 'mine'

/**
 * A Stage 04 view's config as a Stage 11 one. Mirrors the SQL migration (11B) case for case, so both are tested on the
 * same table: a project view gets its project as the project filter; `me` becomes `mine`; every old view shows any
 * status (the old pages showed Done too); All projects views keep their grouping by project.
 */
export function migrateLegacyViewConfig(
  scope: LegacyViewScope,
  projectId: string | null,
  config: unknown
): TaskViewConfig {
  const source = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
  const filters = {
    ...((source.filters && typeof source.filters === 'object' ? source.filters : {}) as object),
  } as Record<string, unknown>
  const timeline = (source.timeline && typeof source.timeline === 'object' ? source.timeline : {}) as Record<
    string,
    unknown
  >
  const assignee =
    filters.assignee === 'me' ? ASSIGNEE_FILTER_MINE : filters.assignee === 'anyone' ? '' : filters.assignee
  const next: Record<string, unknown> = {
    ...filters,
    assignee: assignee ?? '',
    // Only My tasks had a status filter; the other pages showed every status.
    status: scope === 'mine' && typeof filters.status === 'string' ? filters.status : '',
    project: scope === 'project' ? (projectId ?? '') : scope === 'all' ? '' : filters.project,
  }
  // Epics and labels belonged to the one project of a project view.
  if (scope !== 'project') {
    delete next.epic
    delete next.labels
  }
  return parseViewConfig({
    layout: source.layout,
    grouping: scope === 'all' ? 'project' : source.grouping,
    sort: 'updated',
    filters: next,
    properties: source.properties,
    timeline,
  })
}
