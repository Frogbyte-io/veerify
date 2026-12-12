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
 *       200: { description: "`{ views: { focus, my, all, waiting, [viewId]: number }, projects: { [projectId or personal]: number }, projectsMine: { [projectId or personal]: number } }` (`projectsMine`: open tasks assigned to the caller per project)" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { isSingleProjectFilter, viewStateFromConfig, type TaskViewConfig } from '~/lib/task-view-config'
import type { DueFilter } from '~/lib/task-due'
import type { TaskReadinessFilter } from '~/lib/task-dependencies'
import { TASK_STATUSES, type TaskPriority, type TaskStatus, type TaskType } from '~/lib/tasks'
import { listBuiltinViews } from '~/server/services/tasks/builtin-views'
import { countOpenTasksBySpace, countTasksAcross, type AcrossFilters } from '~/server/services/tasks/tasks'
import { getTaskView } from '~/server/services/tasks/views'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskCountsQuerySchema } from '~/server/utils/task-input'
import { narrowTaskListScope, resolveTaskListScope } from '~/server/utils/task-list-scope'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const userId = session.user.id
  const query = validateQuery(event, taskCountsQuerySchema)
  const all = await resolveTaskListScope(organizationId, userId, undefined)

  /** Open tasks a view shows (Done ones when it filters Done); 0 for a project the caller can no longer open. */
  async function countFor(config: TaskViewConfig): Promise<number> {
    const state = viewStateFromConfig(config)
    let scope
    try {
      // The projects were listed once for the request; narrowing only refuses (403) a project not among them.
      scope = narrowTaskListScope(all.projects, userId, state.project || undefined)
    } catch (error) {
      if ((error as { statusCode?: number })?.statusCode === 403) return 0
      throw error
    }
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
      readiness: (state.readiness || undefined) as TaskReadinessFilter | undefined,
      area: state.area || undefined,
    }
    return countTasksAcross({
      projectIds: scope.projectIds,
      personalOwnerId: scope.personalOwnerId,
      actorUserId: userId,
      filters,
    })
  }

  const views: Record<string, number> = {}
  const builtins = await listBuiltinViews(userId, organizationId)
  const counted = await Promise.all([
    ...builtins.map(async (view) => [view.key, await countFor(view.config)] as const),
    ...query.views.map(async (id) => {
      // The same visibility rules as opening the view; another workspace's views are not counted here.
      const view = await getTaskView(userId, id)
      if (!view || view.organizationId !== organizationId) return null
      return [id, await countFor(view.config)] as const
    }),
  ])
  for (const entry of counted) if (entry) views[entry[0]] = entry[1]
  const [projects, projectsMine] = await Promise.all([
    countOpenTasksBySpace({ projectIds: all.projectIds, personalOwnerId: userId }),
    countOpenTasksBySpace({ projectIds: all.projectIds, personalOwnerId: userId, assignedTo: userId }),
  ])
  for (const id of [...all.projectIds, 'personal']) {
    projects[id] ??= 0
    projectsMine[id] ??= 0
  }
  return createSuccessResponse({ views, projects, projectsMine })
})
