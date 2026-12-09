/**
 * What a task view (saved or built-in, Stage 11) may name for a person: the projects of the workspace they can open
 * with Tasks on, and labels of those projects. Configs are cleaned against it when written and when read, so a view
 * never hands out the id of a project or label someone cannot open.
 */
import { and, inArray } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { isProjectIdFilter, splitViewSet, type TaskViewConfig } from '~/lib/task-view-config'
import { db } from '~/server/database/drizzle'
import { taskLabel } from '~/server/database/schema/tasks'
import { listAccessibleProjects } from '~/server/utils/project-access'

/** Projects of the workspace the user can open with Tasks on (No project included). */
export async function visibleTaskProjectIds(organizationId: string, userId: string): Promise<string[]> {
  const projects = await listAccessibleProjects(organizationId, userId, { includeWorkspace: true })
  return projects
    .filter((p) => isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled'))
    .map((p) => p.id)
}

/** The ids among `ids` that are labels of these projects. */
export async function labelsAmong(ids: string[], projectIds: string[]): Promise<Set<string>> {
  const wanted = ids.filter((id) => id !== 'none')
  if (!wanted.length || !projectIds.length) return new Set()
  const rows = await db
    .select({ id: taskLabel.id })
    .from(taskLabel)
    .where(and(inArray(taskLabel.id, wanted), inArray(taskLabel.projectId, projectIds)))
  return new Set(rows.map((row) => row.id))
}

/** A config without a project filter, epic or labels the reader cannot open. */
export function sanitizeFor(
  config: TaskViewConfig,
  visibleProjects: string[],
  visibleLabels: Set<string>
): TaskViewConfig {
  const filters = { ...config.filters }
  if (isProjectIdFilter(filters.project) && !visibleProjects.includes(filters.project)) {
    filters.project = ''
    filters.epic = ''
  }
  const labels = splitViewSet(filters.labels)
  if (labels.length && labels[0] !== 'none') filters.labels = labels.filter((id) => visibleLabels.has(id)).join(',')
  return { ...config, filters }
}
