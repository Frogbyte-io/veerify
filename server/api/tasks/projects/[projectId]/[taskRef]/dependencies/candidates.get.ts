/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/dependencies/candidates:
 *   get:
 *     tags: [Tasks]
 *     summary: Find tasks to link as dependencies
 *     description: >
 *       Tasks the caller could link to this one, by title or key (`q`, at least two characters), any status, most
 *       recently updated first, at most 30. A project task searches the projects of its own workspace the caller can
 *       open with Tasks on (whatever the active workspace is); a personal task searches the caller's personal tasks.
 *       Leaves out the task itself. Project tasks: any project member, with the Tasks tool on. With `projectId` =
 *       `personal`: the caller's own personal task (`ME-n`) only. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: findTaskDependencyCandidates
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string, description: "A project id, or personal for the caller's own personal tasks" }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *       - in: query
 *         name: q
 *         required: true
 *         schema: { type: string, minLength: 2, maxLength: 100 }
 *     responses:
 *       200: { description: "`{ tasks }`: id, key, title, status, projectId" }
 *       400: { description: Invalid query parameters }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { listTasksAcross } from '~/server/services/tasks/tasks'
import { createSuccessResponse } from '~/server/utils/response'
import { taskDependencyCandidatesQuerySchema } from '~/server/utils/task-input'
import { resolveTaskListScope } from '~/server/utils/task-list-scope'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateQuery } from '~/server/utils/validation'

const LIMIT = 30

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadSpaceRouteTask(event)
  const userId = session.user.id
  const { q } = validateQuery(event, taskDependencyCandidatesQuerySchema)
  // A project task links within its own workspace (`applyTaskDependencyChanges`), so search there, not in the active
  // one: a task opened through a link may belong to another workspace of the caller.
  const scope = project
    ? { projectIds: (await resolveTaskListScope(project.organizationId, userId, undefined)).projectIds, personal: null }
    : { projectIds: [], personal: userId }
  const { tasks } = await listTasksAcross({
    projectIds: scope.projectIds,
    personalOwnerId: scope.personal,
    actorUserId: userId,
    filters: { q },
    sort: 'updated',
    limit: LIMIT + 1,
    offset: 0,
  })
  return createSuccessResponse({
    tasks: tasks
      .filter((row) => row.id !== task.id)
      .slice(0, LIMIT)
      .map((row) => ({ id: row.id, key: row.key, title: row.title, status: row.status, projectId: row.projectId })),
  })
})
