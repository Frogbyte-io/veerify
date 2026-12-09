/**
 * @openapi
 * /api/tasks/counts:
 *   get:
 *     tags: [Tasks]
 *     summary: Open-task counts for the Tasks page sidebar
 *     description: >
 *       Open tasks in the active workspace for the Tasks page's sidebar: `views` has the built-in views as the caller
 *       sees them (`my`, `all`), `projects` each project the caller can open with Tasks on (No project under its id,
 *       and `personal` for the caller's own personal tasks). A view that filters Done counts its Done tasks. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: countTasksPage
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ views: { my, all }, projects: { [projectId or personal]: number } }`" }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { listBuiltinViews } from '~/server/services/tasks/builtin-views'
import { countOpenTasksBySpace, countTasksAcross, type AcrossFilters } from '~/server/services/tasks/tasks'
import { isProjectIdFilter, viewStateFromConfig } from '~/lib/task-view-config'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { resolveTaskListScope } from '~/server/utils/task-list-scope'
import { TASK_STATUSES, type TaskPriority, type TaskStatus, type TaskType } from '~/lib/tasks'
import type { DueFilter } from '~/lib/task-due'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const userId = session.user.id
  const all = await resolveTaskListScope(organizationId, userId, undefined)

  const views: Record<string, number> = {}
  for (const view of await listBuiltinViews(userId, organizationId)) {
    const state = viewStateFromConfig(view.config)
    // A view filtered to a project the caller can no longer open counts nothing (the page answers 403 for it).
    const scope = await resolveTaskListScope(organizationId, userId, state.project || undefined).catch(() => null)
    if (!scope) {
      views[view.key] = 0
      continue
    }
    const status = state.status || 'open'
    const filters: AcrossFilters = {
      assignee: state.assignee || undefined,
      // The sidebar counts what is still to do, unless the view is about Done.
      ...(status === 'done' ? { openness: 'done' as const } : { openness: 'open' as const }),
      ...((TASK_STATUSES as readonly string[]).includes(status) && status !== 'done'
        ? { status: [status as TaskStatus] }
        : {}),
      type: (state.type || undefined) as TaskType | undefined,
      priority: (state.priority || undefined) as TaskPriority | undefined,
      due: (state.due || undefined) as DueFilter | undefined,
      labels: state.labels === 'none' ? 'none' : state.labels ? state.labels.split(',') : undefined,
      epicId: isProjectIdFilter(state.project) && state.epic ? state.epic : undefined,
    }
    views[view.key] = await countTasksAcross({
      projectIds: scope.projectIds,
      personalOwnerId: scope.personalOwnerId,
      actorUserId: userId,
      filters,
    })
  }
  const projects = await countOpenTasksBySpace({ projectIds: all.projectIds, personalOwnerId: userId })
  for (const id of [...all.projectIds, 'personal']) projects[id] ??= 0
  return createSuccessResponse({ views, projects })
})
