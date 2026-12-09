/**
 * Where quick-create puts a new task (Stage 09): the projects it offers and which one is picked first. Pure, except
 * for the remembered last project, which lives in this browser only (a per-viewer convenience).
 */
import { PERSONAL_SPACE } from '~/lib/tasks'
import { projectLabelAmong } from '~/lib/tasks-view'

export type CreateProjectSource = {
  id: string
  name: string
  organizationId?: string | null
  organizationName?: string | null
  /** Projects of the active workspace carry their tool switches; one with Tasks off is not offered. */
  modules?: { tasksEnabled?: boolean } | null
}

export type CreateChoice = { id: string; label: string }

const LAST_PROJECT_KEY = 'veerify:tasks:last-create-project'

/** The projects a task can be created in (Tasks on), labelled with their workspace when the list spans several. */
export function taskCreateChoices(projects: readonly CreateProjectSource[]): CreateChoice[] {
  const open = projects.filter((project) => project.modules?.tasksEnabled !== false)
  return open.map((project) => ({ id: project.id, label: projectLabelAmong(project, open) }))
}

/**
 * The destination picked when the dialog opens: the open project (`current`), else for All projects the last project
 * a task was created in when it is still offered, else the first one; `personal` when that is the page's default
 * (My tasks, Personal) or no project is offered.
 */
export function defaultCreateDestination(params: {
  current: string | null
  choices: readonly CreateChoice[]
  lastUsed: string | null
  preferPersonal?: boolean
}): string {
  const { current, choices, lastUsed, preferPersonal } = params
  if (current === PERSONAL_SPACE || preferPersonal) return PERSONAL_SPACE
  const offered = (id: string | null) => Boolean(id) && choices.some((choice) => choice.id === id)
  if (current && offered(current)) return current
  if (current && !choices.length) return current
  if (offered(lastUsed)) return lastUsed!
  return choices[0]?.id ?? PERSONAL_SPACE
}

export function readLastCreateProject(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY)
  } catch {
    return null
  }
}

export function rememberCreateProject(projectId: string): void {
  if (projectId === PERSONAL_SPACE) return
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, projectId)
  } catch {
    // Not remembered: the first project is picked next time.
  }
}
