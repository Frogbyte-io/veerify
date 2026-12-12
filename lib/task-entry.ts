/**
 * The Tasks page's two entries (Stage 12E): the menu's project **Tasks** (`/tasks?project=<id>`) and **My tasks**
 * (`/tasks`). Same page and data; the entry decides the views column, the defaults and the title. Pure, shared by the
 * page and the menu.
 */
import {
  ASSIGNEE_FILTER_MINE,
  defaultViewState,
  PROJECT_FILTER_PERSONAL,
  VIEW_LAYOUTS,
  type ViewLayout,
  type ViewState,
} from '~/lib/task-view-config'

export type TaskEntry = 'project' | 'mine'

/** The pseudo view key of the project entry (never sent to the views API). */
export const PROJECT_ENTRY_VIEW = 'project'

/** Layout a project's Tasks opens with until the person picks another one. */
export const PROJECT_ENTRY_DEFAULT_LAYOUT: ViewLayout = 'board'

/** The project entry: a `project` naming one project (an id, `none` or `active`) and no `view`; else My tasks. */
export function taskEntryOf(query: Record<string, unknown>): TaskEntry {
  const view = query.view
  if (typeof view === 'string' && view) return 'mine'
  const project = query.project
  if (typeof project !== 'string' || !project || project === PROJECT_FILTER_PERSONAL) return 'mine'
  return 'project'
}

export function isViewLayout(value: unknown): value is ViewLayout {
  return typeof value === 'string' && (VIEW_LAYOUTS as readonly string[]).includes(value)
}

/** The project entry's base: every open task of that project, ungrouped, in the remembered layout (board at first). */
export function projectEntryState(projectId: string, layout?: string | null): ViewState {
  return {
    ...defaultViewState(),
    project: projectId,
    group: 'none',
    layout: isViewLayout(layout) ? layout : PROJECT_ENTRY_DEFAULT_LAYOUT,
  }
}

/** The project entry's built-in choices in its views column. */
export type ProjectPreset = { kind: 'all' } | { kind: 'mine' } | { kind: 'epic'; epicId: string }

/**
 * Which preset the changes from the project base amount to (null: something else changed, an unsaved view). The
 * project entry's Assigned to me and epic shortcuts are not unsaved changes.
 */
export function projectPresetOf(state: ViewState, changedKeys: readonly string[]): ProjectPreset | null {
  if (!changedKeys.length) return { kind: 'all' }
  if (changedKeys.length !== 1) return null
  if (changedKeys[0] === 'assignee' && state.assignee === ASSIGNEE_FILTER_MINE) return { kind: 'mine' }
  if (changedKeys[0] === 'epic' && state.epic) return { kind: 'epic', epicId: state.epic }
  return null
}

/** The URL query of a project preset (the project entry: no `view`). */
export function projectPresetQuery(projectId: string, preset: ProjectPreset): Record<string, string> {
  if (preset.kind === 'mine') return { project: projectId, assignee: ASSIGNEE_FILTER_MINE }
  if (preset.kind === 'epic') return { project: projectId, epic: preset.epicId }
  return { project: projectId }
}
