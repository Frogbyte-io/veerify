/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/dependencies:
 *   get:
 *     tags: [Tasks]
 *     summary: List a task's dependencies
 *     description: >
 *       What the task needs done first (`needs`), what needs it (`unlocks`) and whether it is Ready or Blocked
 *       (`readiness`: ready, blocked or null). Linked tasks in projects you cannot open are not listed; `needsHidden`
 *       counts the open ones. Project tasks: any project member, with the Tasks tool on. With `projectId` =
 *       `personal`: the caller's own personal task (`ME-n`) only. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskDependencies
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
 *     responses:
 *       200: { description: "needs, unlocks (id, key, title, status, projectId, readiness), needsHidden, readiness" }
 *       401: { description: Not authenticated }
 *       403: { description: "No access to this project, or Tasks is off (project tasks)" }
 *       404: { description: Project or task not found }
 */
import { createSuccessResponse } from '~/server/utils/response'
import { dependencyInfoFor } from '~/server/utils/task-dependency-route'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await dependencyInfoFor(task, session.user.id))
})
