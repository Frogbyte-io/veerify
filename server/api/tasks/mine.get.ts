/**
 * @openapi
 * /api/tasks/mine:
 *   get:
 *     tags: [Tasks]
 *     summary: My tasks
 *     description: >
 *       Every task the caller can open across all their workspaces (projects with Tasks on, restricted ones only
 *       when they have access) plus their personal tasks, newest update first. `assignee`: `me` (default; personal
 *       tasks count as the caller's), `anyone`, or `none` (unassigned project tasks; personal tasks left out).
 *       `project` narrows to one project id or `personal`. `projects` lists every project in view (name, key,
 *       workspace) for filters and grouping. Pages with `limit` (1-500, default 200) and `offset`; `hasMore` says
 *       whether another page exists. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listMyTasks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: assignee
 *         schema: { type: string, enum: [me, anyone, none], default: me }
 *       - in: query
 *         name: project
 *         schema: { type: string, description: "A project id, or personal" }
 *       - in: query
 *         name: status
 *         schema: { type: string, description: "backlog, todo, in_progress, waiting, review or done; comma separated" }
 *       - in: query
 *         name: board
 *         schema: { type: string, enum: ['1'], description: "Leave out Done tasks past each project's Done retention (14 days for personal tasks), as a board does" }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [bug, story, task] }
 *       - in: query
 *         name: due
 *         schema: { type: string, enum: [overdue, today, next7, later, none], description: "Due bucket: overdue (before today, not Done), today, next7 (tomorrow to today + 7), later, none (no due date)" }
 *       - in: query
 *         name: today
 *         schema: { type: string, format: date, description: "The viewer's calendar date (YYYY-MM-DD) the due bucket is measured from; the UTC date when missing" }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 500, default: 200 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, default: 0 }
 *     responses:
 *       200: { description: "`{ tasks, projects, hasMore }`; tasks as in the project task list, personal ones with projectId null and ownerUserId set" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "`project` is not a project the caller can open with Tasks on" }
 */
import { isModuleEnabled } from '~/lib/modules'
import { PERSONAL_SPACE } from '~/lib/tasks'
import { listTaskProjectRefs, listTasksAcross } from '~/server/services/tasks/tasks'
import { workspaceProjectsWithTasks } from '~/server/services/tasks/workspace-project'
import { requireAuth } from '~/server/utils/auth-middleware'
import { listAccessibleProjectsForUser } from '~/server/utils/project-access'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { myTasksQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const userId = session.user.id
  const query = validateQuery(event, myTasksQuerySchema)

  const open = (await listAccessibleProjectsForUser(userId, { includeWorkspace: true })).filter((p) =>
    isModuleEnabled(p.settings as Record<string, unknown> | null, 'tasksEnabled')
  )
  // No project counts only once it holds a task: preparing it (and then cancelling) must not make Tasks look in use.
  const usedWorkspaceProjects = await workspaceProjectsWithTasks(
    open.filter((p) => p.kind === 'workspace').map((p) => p.id)
  )
  const projectIds = open.filter((p) => p.kind !== 'workspace' || usedWorkspaceProjects.has(p.id)).map((p) => p.id)

  let inView = projectIds
  let personalOwnerId: string | null = userId
  if (query.project === PERSONAL_SPACE) inView = []
  else if (query.project) {
    if (!projectIds.includes(query.project)) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        data: createErrorResponse(ErrorCode.FORBIDDEN, 'You cannot open tasks in this project'),
      })
    }
    inView = [query.project]
    personalOwnerId = null
  }

  const { tasks, hasMore } = await listTasksAcross({
    projectIds: inView,
    personalOwnerId,
    actorUserId: userId,
    filters: {
      assignee: query.assignee,
      status: query.status,
      type: query.type,
      due: query.due,
      today: query.today,
      ...(query.board === '1' ? { board: true } : {}),
    },
    limit: query.limit,
    offset: query.offset,
  })
  return createSuccessResponse({ tasks, projects: await listTaskProjectRefs(projectIds), hasMore })
})
