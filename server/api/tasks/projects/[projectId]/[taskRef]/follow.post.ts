/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/follow:
 *   post:
 *     tags: [Tasks]
 *     summary: Follow a task
 *     description: >
 *       The caller follows the task: they are notified of its status changes, comments (internal ones too) and
 *       assignee changes. Following again changes nothing. Any project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: followTask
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
 *       200: { description: "`{ following, followers }`: whether the caller follows the task, and every follower (id, name, image)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found" }
 */
import { setTaskFollowing } from '~/server/services/tasks/followers'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await setTaskFollowing(space, task.id, session.user.id, true))
})
