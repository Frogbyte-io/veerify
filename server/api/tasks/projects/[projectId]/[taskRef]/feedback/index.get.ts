/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/feedback:
 *   get:
 *     tags: [Tasks]
 *     summary: List feedback linked to a task
 *     description: >
 *       Feedback posts linked to the task. Tasks linked to a post: list tasks with `feedback=<id>`. Any project
 *       member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskFeedback
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: taskRef
 *         required: true
 *         schema: { type: string, description: "Task id or key, e.g. VEER-31" }
 *     responses:
 *       200: { description: "Linked feedback posts: id, title, status, voteCount, productId" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found" }
 */
import { listTaskFeedback } from '~/server/services/tasks/feedback-links'
import { createSuccessResponse } from '~/server/utils/response'
import { loadRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { project, task } = await loadRouteTask(event)
  return createSuccessResponse(await listTaskFeedback(project.id, task.id))
})
