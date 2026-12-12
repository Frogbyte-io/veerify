/**
 * @openapi
 * /api/tasks/all:
 *   get:
 *     tags: [Tasks]
 *     summary: Tasks of all projects
 *     description: >
 *       The tasks of every project in the caller's current scope with Tasks on (All projects: every project they
 *       can open in the active workspace; otherwise the active project), newest update first, for showing them
 *       together grouped by project. Personal tasks are never included. Narrow with `projects` (comma-separated
 *       ids within the scope; 403 otherwise) and the filters of the project task list; `board=1` hides Done tasks
 *       completed longer ago than each project's Done retention. Pages with `limit` (1-500, default 200) and
 *       `offset`. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listAllProjectsTasks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: projects
 *         schema: { type: string, description: "Comma-separated project ids within the current scope" }
 *       - in: query
 *         name: status
 *         schema: { type: string, description: "backlog, todo, in_progress, waiting, review or done; comma separated" }
 *       - in: query
 *         name: assignee
 *         schema: { type: string, description: "A user id, me or none" }
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [bug, story, task] }
 *       - in: query
 *         name: priority
 *         schema: { type: string, enum: [none, low, medium, high, urgent] }
 *       - in: query
 *         name: board
 *         schema: { type: string, enum: ['1'] }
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
 *       200: { description: "`{ tasks, projects, hasMore }`; `projects` are the projects in view (name, key, workspace)" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: A requested project is outside the current scope }
 *       409: { description: No project yet }
 */
import { listTaskProjectRefs, listTasksAcross } from '~/server/services/tasks/tasks'
import { requireScopedProjects } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { allTasksQuerySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, projects } = await requireScopedProjects(event, { module: 'tasksEnabled' })
  const query = validateQuery(event, allTasksQuerySchema)
  const projectIds = projects.map((p) => p.id)
  const { tasks, hasMore } = await listTasksAcross({
    projectIds,
    personalOwnerId: null,
    actorUserId: session.user.id,
    filters: {
      status: query.status,
      type: query.type,
      priority: query.priority,
      assignee: query.assignee,
      board: query.board === '1',
      due: query.due,
      today: query.today,
    },
    limit: query.limit,
    offset: query.offset,
  })
  return createSuccessResponse({ tasks, projects: await listTaskProjectRefs(projectIds), hasMore })
})
