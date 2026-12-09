/**
 * What a task view (saved or built-in, Stage 11) may name for a person: the projects of the workspace they can open
 * with Tasks on, and labels of those projects. Configs are cleaned against it when written and when read, so a view
 * never hands out the id of a project or label someone cannot open.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import {
  isProjectIdFilter,
  isSingleProjectFilter,
  PROJECT_FILTER_NONE,
  splitViewSet,
  type TaskViewConfig,
} from '~/lib/task-view-config'
import { db } from '~/server/database/drizzle'
import { project } from '~/server/database/schema/feedback'
import { epic, taskLabel } from '~/server/database/schema/tasks'
import { listAccessibleProjects } from '~/server/utils/project-access'

/** Projects of the workspace the user can open with Tasks on (No project included). */
export async function visibleTaskProjectIds(organizationId: string, userId: string): Promise<string[]> {
  const projects = await listAccessibleProjects(organizationId, userId, { includeWorkspace: true })
  return projects
    .filter((p) => isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled'))
    .map((p) => p.id)
}

/** The ids among `ids` that are labels of these projects. */
/** A query runner: `db`, or the transaction a caller holds locks in (never a second connection then). */
export type ScopeExecutor = Pick<typeof db, 'select'>

export async function labelsAmong(
  ids: string[],
  projectIds: string[],
  executor: ScopeExecutor = db
): Promise<Set<string>> {
  const wanted = ids.filter((id) => id !== 'none')
  if (!wanted.length || !projectIds.length) return new Set()
  const rows = await executor
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(and(inArray(taskLabel.id, wanted), inArray(taskLabel.projectId, projectIds)))
  return new Set(rows.map((row) => row.id))
}

/** Where an epic lives: its project, and whether that is the workspace's No project. */
export type EpicPlace = { projectId: string; workspace: boolean }

/** The epics among `ids` that belong to these projects, with where each lives. */
export async function epicsAmong(
  ids: string[],
  projectIds: string[],
  executor: ScopeExecutor = db
): Promise<Map<string, EpicPlace>> {
  const wanted = [...new Set(ids.filter(Boolean))]
  if (!wanted.length || !projectIds.length) return new Map()
  const rows = await executor
    .select({ id: epic.id, projectId: epic.projectId, kind: project.kind })
    .from(epic)
    .innerJoin(project, eq(project.id, epic.projectId))
    .where(and(inArray(epic.id, wanted), inArray(epic.projectId, projectIds)))
  return new Map(rows.map((row) => [row.id, { projectId: row.projectId, workspace: row.kind === 'workspace' }]))
}

/** Whether an epic filter fits the config's one project (an epic belongs to exactly one project). */
export function epicFitsProject(projectFilter: string | undefined, place: EpicPlace | undefined): boolean {
  if (!place || !isSingleProjectFilter(projectFilter)) return false
  if (projectFilter === PROJECT_FILTER_NONE) return place.workspace
  return place.projectId === projectFilter
}

/** An epic filter (an epic id, or `none` for tasks without one) that applies to the config's one project. */
function epicFilterFits(projectFilter: string | undefined, value: string, epics: Map<string, EpicPlace>): boolean {
  if (value === 'none') return isSingleProjectFilter(projectFilter)
  return epicFitsProject(projectFilter, epics.get(value))
}

/**
 * Configs as `userId` may read them in the workspace (`sanitizeFor` with what they can open), in the same order.
 * Used for every view answer, saved or built-in.
 */
export async function configsForReader(
  userId: string,
  organizationId: string,
  configs: TaskViewConfig[],
  visible?: string[]
): Promise<TaskViewConfig[]> {
  const projects = visible ?? (await visibleTaskProjectIds(organizationId, userId))
  const [labels, epics] = await Promise.all([
    labelsAmong(
      configs.flatMap((config) => splitViewSet(config.filters.labels)),
      projects
    ),
    epicsAmong(
      configs.map((config) => config.filters.epic || '').filter((id) => id && id !== 'none'),
      projects
    ),
  ])
  return configs.map((config) => sanitizeFor(config, projects, labels, epics))
}

/** A config about to be stored by `userId`: an epic filter that is not an epic of its one project is dropped. */
export async function withFittingEpic(
  config: TaskViewConfig,
  visible: string[],
  executor: ScopeExecutor = db
): Promise<TaskViewConfig> {
  const value = config.filters.epic
  if (!value) return config
  const epics = value === 'none' ? new Map<string, EpicPlace>() : await epicsAmong([value], visible, executor)
  if (epicFilterFits(config.filters.project, value, epics)) return config
  return { ...config, filters: { ...config.filters, epic: '' } }
}

/**
 * A config without a project filter, epic or labels the reader cannot open. An epic stays only when it is one of the
 * reader's `visibleEpics` and belongs to the view's project.
 */
export function sanitizeFor(
  config: TaskViewConfig,
  visibleProjects: string[],
  visibleLabels: Set<string>,
  visibleEpics: Map<string, EpicPlace> = new Map()
): TaskViewConfig {
  const filters = { ...config.filters }
  if (isProjectIdFilter(filters.project) && !visibleProjects.includes(filters.project)) {
    filters.project = ''
    filters.epic = ''
  }
  if (filters.epic && !epicFilterFits(filters.project, filters.epic, visibleEpics)) filters.epic = ''
  const labels = splitViewSet(filters.labels)
  if (labels.length && labels[0] !== 'none') filters.labels = labels.filter((id) => visibleLabels.has(id)).join(',')
  return { ...config, filters }
}
