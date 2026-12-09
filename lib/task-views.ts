/**
 * Saved task views (`task_view`): what a view stores and how a page's state, its URL and a view relate.
 *
 * A page keeps a flat state (`ViewState`: `layout`, `group` and its filter keys, the same names as its URL query).
 * A view's config is that state in the stored shape (`TaskViewConfig`). The page shows `base` (the active view's
 * state, or the scope's default) overridden by every key its URL carries, so a change that is not saved yet is just
 * a URL that differs from the view, and `''` in the URL clears a value the view set. Shared by the server (which
 * canonicalises configs on write) and the pages.
 */
import { DUE_FILTERS } from '~/lib/task-due'
import { TIMELINE_SCALES } from '~/lib/task-timeline'
import { TASK_PRIORITIES, TASK_STATUSES, TASK_TYPES } from '~/lib/tasks'

export const TASK_VIEW_SCOPES = ['project', 'all', 'mine'] as const
export type TaskViewScope = (typeof TASK_VIEW_SCOPES)[number]

export const TASK_VIEW_VISIBILITIES = ['private', 'workspace'] as const
export type TaskViewVisibility = (typeof TASK_VIEW_VISIBILITIES)[number]

export const TASK_VIEW_LAYOUTS = ['board', 'list', 'timeline'] as const
export type TaskViewLayout = (typeof TASK_VIEW_LAYOUTS)[number]

export const TASK_VIEW_GROUPINGS = ['none', 'project', 'status', 'due', 'label'] as const
export type TaskViewGrouping = (typeof TASK_VIEW_GROUPINGS)[number]

/** Properties a view may list as shown. Stored for later layouts; no picker yet. */
export const TASK_VIEW_PROPERTIES = ['key', 'type', 'status', 'priority', 'updatedAt', 'epic', 'assignees'] as const

export const TASK_VIEW_NAME_MAX = 60

/** The unsaved first tab of each page. */
export const DEFAULT_VIEW_LABELS: Record<TaskViewScope, string> = {
  project: 'All tasks',
  all: 'All projects',
  mine: 'Assigned to me',
}

export const TASK_VIEW_VISIBILITY_LABELS: Record<TaskViewVisibility, string> = {
  private: 'Only me',
  workspace: 'Everyone in the workspace',
}

export type ViewState = Record<string, string>

export type TaskViewConfig = {
  layout: TaskViewLayout
  grouping: TaskViewGrouping
  filters: Record<string, string>
  properties: string[]
  /** The timeline's scale and lanes (URL keys `scale` and `lanes`); kept whatever the layout. */
  timeline: { scale: string; lanes: string }
}

type Field = {
  key: string
  kind: 'layout' | 'grouping' | 'filter' | 'timeline'
  default: string
  /** Allowed values; absent means any text up to 200 characters (an id, `me`, `none`). */
  values?: readonly string[]
  /** Whether `''` (no filter) is allowed. */
  empty?: boolean
  /**
   * A set of ids, comma separated: split, trimmed, de-duplicated and sorted (the same set is the same config and the
   * same URL), at most `max` of them; `exclusive` (e.g. `none`) is only valid alone.
   */
  multi?: { max: number; exclusive?: string }
}

/** Ids a `labels` filter may hold at once. */
export const TASK_VIEW_LABELS_MAX = 20

type ScopeSpec = { layout: TaskViewLayout; grouping: TaskViewGrouping; fields: Field[] }

/** `''`, `none` (tasks without labels) or label ids of the project: tasks with any of them. */
const labelsField: Field = {
  key: 'labels',
  kind: 'filter',
  default: '',
  empty: true,
  multi: { max: TASK_VIEW_LABELS_MAX, exclusive: 'none' },
}

const typeField: Field = { key: 'type', kind: 'filter', default: '', values: TASK_TYPES, empty: true }
const freeAssignee: Field = { key: 'assignee', kind: 'filter', default: '', empty: true }
const dueField: Field = { key: 'due', kind: 'filter', default: '', values: DUE_FILTERS, empty: true }
const scaleField: Field = { key: 'scale', kind: 'timeline', default: 'week', values: TIMELINE_SCALES }
const crossLayout: Field = { key: 'layout', kind: 'layout', default: 'list', values: ['list', 'timeline'] }
const crossLanes: Field = { key: 'lanes', kind: 'timeline', default: 'project', values: ['project', 'assignee'] }

const SCOPES: Record<TaskViewScope, ScopeSpec> = {
  project: {
    layout: 'board',
    grouping: 'none',
    fields: [
      { key: 'layout', kind: 'layout', default: 'board', values: TASK_VIEW_LAYOUTS },
      freeAssignee,
      typeField,
      { key: 'priority', kind: 'filter', default: '', values: TASK_PRIORITIES, empty: true },
      { key: 'epic', kind: 'filter', default: '', empty: true },
      dueField,
      labelsField,
      // The list layout groups by label; the board keeps its status columns and the timeline its lanes.
      { key: 'group', kind: 'grouping', default: 'none', values: ['none', 'label'] },
      scaleField,
      { key: 'lanes', kind: 'timeline', default: 'epic', values: ['epic', 'assignee'] },
    ],
  },
  all: {
    layout: 'list',
    grouping: 'project',
    fields: [
      crossLayout,
      freeAssignee,
      typeField,
      { key: 'priority', kind: 'filter', default: '', values: TASK_PRIORITIES, empty: true },
      dueField,
      scaleField,
      crossLanes,
    ],
  },
  mine: {
    layout: 'list',
    grouping: 'project',
    fields: [
      crossLayout,
      { key: 'assignee', kind: 'filter', default: 'me', values: ['me', 'anyone', 'none'] },
      { key: 'project', kind: 'filter', default: '', empty: true },
      { key: 'status', kind: 'filter', default: '', values: TASK_STATUSES, empty: true },
      typeField,
      dueField,
      { key: 'group', kind: 'grouping', default: 'project', values: ['project', 'status', 'due'] },
      scaleField,
      crossLanes,
    ],
  },
}

export function isTaskViewScope(value: unknown): value is TaskViewScope {
  return typeof value === 'string' && (TASK_VIEW_SCOPES as readonly string[]).includes(value)
}

/** A set field's canonical value (sorted, unique ids), or null when it is not one the field accepts. */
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
  if (field.multi) {
    const value = normalizeSet(field.multi, raw)
    return value === '' && !field.empty ? null : value
  }
  if (field.values) return field.values.includes(raw) ? raw : null
  return raw.slice(0, 200)
}

/** The ids of a set value (`''` → none). */
export function splitViewSet(value: string | undefined): string[] {
  return value ? value.split(',') : []
}

export function defaultViewState(scope: TaskViewScope): ViewState {
  return Object.fromEntries(SCOPES[scope].fields.map((field) => [field.key, field.default]))
}

/** The page state a stored config stands for; anything unknown or invalid takes the scope's default. */
export function viewStateFromConfig(scope: TaskViewScope, config: unknown): ViewState {
  const source = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
  const filters = (source.filters && typeof source.filters === 'object' ? source.filters : {}) as Record<
    string,
    unknown
  >
  const timeline = (source.timeline && typeof source.timeline === 'object' ? source.timeline : {}) as Record<
    string,
    unknown
  >
  const state: ViewState = {}
  for (const field of SCOPES[scope].fields) {
    const raw =
      field.kind === 'layout'
        ? source.layout
        : field.kind === 'grouping'
          ? source.grouping
          : field.kind === 'timeline'
            ? timeline[field.key]
            : filters[field.key]
    state[field.key] = normalize(field, raw) ?? field.default
  }
  return state
}

/** The stored shape of a page state (scopes without a layout or grouping choice store their fixed one). */
export function viewConfigFromState(
  scope: TaskViewScope,
  state: ViewState,
  properties: readonly string[] = []
): TaskViewConfig {
  const spec = SCOPES[scope]
  const canonical = viewStateFromConfig(scope, {
    layout: state.layout,
    grouping: state.group,
    filters: state,
    timeline: { scale: state.scale, lanes: state.lanes },
  })
  const filters: Record<string, string> = {}
  for (const field of spec.fields) if (field.kind === 'filter') filters[field.key] = canonical[field.key] ?? ''
  const known = new Set<string>(TASK_VIEW_PROPERTIES)
  return {
    layout: (canonical.layout as TaskViewLayout) || spec.layout,
    grouping: (canonical.group as TaskViewGrouping) || spec.grouping,
    filters,
    properties: [...new Set(properties.filter((name) => known.has(name)))],
    timeline: { scale: canonical.scale ?? 'week', lanes: canonical.lanes ?? '' },
  }
}

/** A config as stored: canonical for its scope, whatever was sent. */
export function parseViewConfig(scope: TaskViewScope, raw: unknown): TaskViewConfig {
  const properties =
    raw && typeof raw === 'object' && Array.isArray((raw as { properties?: unknown }).properties)
      ? ((raw as { properties: unknown[] }).properties.filter((name) => typeof name === 'string') as string[])
      : []
  return viewConfigFromState(scope, viewStateFromConfig(scope, raw), properties)
}

/** `base` overridden by every key the URL carries (`''` too); a value the field does not accept keeps the base. */
export function applyViewQuery(scope: TaskViewScope, base: ViewState, query: Record<string, unknown>): ViewState {
  const state: ViewState = {}
  for (const field of SCOPES[scope].fields) {
    const fallback = base[field.key] ?? field.default
    state[field.key] = field.key in query ? (normalize(field, query[field.key]) ?? fallback) : fallback
  }
  return state
}

/** Keys whose value differs from `base`, in field order. A view with none is unchanged. */
export function changedViewKeys(scope: TaskViewScope, state: ViewState, base: ViewState): string[] {
  return SCOPES[scope].fields.map((field) => field.key).filter((key) => (state[key] ?? '') !== (base[key] ?? ''))
}

/** The page URL query for `state` on top of `base`: `view` (when a view is open) plus every changed key. */
export function viewQuery(
  scope: TaskViewScope,
  state: ViewState,
  base: ViewState,
  viewId: string | null
): Record<string, string> {
  const query: Record<string, string> = {}
  if (viewId) query.view = viewId
  for (const key of changedViewKeys(scope, state, base)) query[key] = state[key] ?? ''
  return query
}
