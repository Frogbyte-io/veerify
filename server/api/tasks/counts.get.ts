/**
 * @openapi
 * /api/tasks/counts:
 *   get:
 *     tags: [Tasks]
 *     summary: Open-task counts for the Tasks page sidebar
 *     description: >
 *       Open tasks in the active workspace for the Tasks page's sidebar: `views` has the built-in views as the caller
 *       sees them (`my`, `all`) and each saved view asked for with `views` (comma-separated ids, at most 25; views the
 *       caller cannot see or of another workspace are left out), `projects` each project the caller can open with
 *       Tasks on (No project under its id, and `personal` for the caller's own personal tasks). A view that filters
 *       Done counts its Done tasks. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: countTasksPage
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: views
 *         schema: { type: string, description: "Saved view ids, comma separated, at most 25" }
 *       - in: query
 *         name: today
 *         schema: { type: string, format: date, description: "The viewer's calendar date due filters are measured from" }
 *     responses:
 *       200: { description: "`{ views: { my, all, [viewId]: number }, projects: { [projectId or personal]: number } }`" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import {
  isSingleProjectFilter,
  migrateLegacyViewConfig,
  viewStateFromConfig,
  type TaskViewConfig,
} from '~/lib/task-view-config'
import type { DueFilter } from '~/lib/task-due'
import { TASK_STATUSES, type TaskPriority, type TaskStatus, type TaskType } from '~/lib/tasks'
import { listBuiltinViews } from '~/server/services/tasks/builtin-views'
import { countOpenTasksBySpace, countTasksAcross, type AcrossFilters } from '~/server/services/tasks/tasks'
import { getTaskView } from '~/server/services/tasks/views'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskCountsQuerySchema } from '~/server/utils/task-input'
import { resolveTaskListScope } from '~/server/utils/task-list-scope'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const userId = session.user.id
  const query = validateQuery(event, taskCountsQuerySchema)
  const all = await resolveTaskListScope(organizationId, userId, undefined)

  /** Open tasks a view shows (Done ones when it filters Done); 0 for a project the caller can no longer open. */
  async function countFor(config: TaskViewConfig): Promise<number> {
    const state = viewStateFromConfig(config)
    const scope = await resolveTaskListScope(organizationId, userId, state.project || undefined).catch(() => null)
    if (!scope) return 0
    const status = state.status || 'open'
    const filters: AcrossFilters = {
      assignee: state.assignee || undefined,
      // The sidebar counts what is still to do, unless the view is about Done.
      openness: status === 'done' ? 'done' : 'open',
      ...((TASK_STATUSES as readonly string[]).includes(status) && status !== 'done'
        ? { status: [status as TaskStatus] }
        : {}),
      type: (state.type || undefined) as TaskType | undefined,
      priority: (state.priority || undefined) as TaskPriority | undefined,
      due: (state.due || undefined) as DueFilter | undefined,
      today: query.today,
      labels: state.labels === 'none' ? 'none' : state.labels ? state.labels.split(',') : undefined,
      epicId: isSingleProjectFilter(state.project) && state.epic ? state.epic : undefined,
    }
    return countTasksAcross({
      projectIds: scope.projectIds,
      personalOwnerId: scope.personalOwnerId,
      actorUserId: userId,
      filters,
    })
  }

  const views: Record<string, number> = {}
  for (const view of await listBuiltinViews(userId, organizationId)) views[view.key] = await countFor(view.config)
  for (const id of query.views) {
    // The same visibility rules as opening the view; another workspace's views are not counted here.
    const view = await getTaskView(userId, id)
    if (!view || view.organizationId !== organizationId) continue
    views[id] = await countFor(migrateLegacyViewConfig(view.scope, view.projectId, view.config))
  }
  const projects = await countOpenTasksBySpace({ projectIds: all.projectIds, personalOwnerId: userId })
  for (const id of [...all.projectIds, 'personal']) projects[id] ??= 0
  return createSuccessResponse({ views, projects })
})
