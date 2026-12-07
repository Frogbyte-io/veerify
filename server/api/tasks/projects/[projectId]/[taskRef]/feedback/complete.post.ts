/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/feedback/complete:
 *   post:
 *     tags: [Tasks]
 *     summary: Mark linked feedback completed
 *     description: >
 *       Sets every linked feedback post that is not completed to `completed`, through the feedback status flow,
 *       so the project's members, the post's subscribers, contacts of linked support conversations and the
 *       project's Discord webhook receive the same notifications as when the status is changed by hand. Any
 *       project member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: completeTaskFeedback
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
 *       200: { description: "The posts that were changed: id, title, status, voteCount, productId" }
 *       400: { description: "The project's feedback statuses have no completed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found" }
 */
import { completeLinkedFeedback } from '~/server/services/tasks/feedback-links'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadRouteTask(event)
  const changed = await completeLinkedFeedback(project.id, task.id, { id: session.user.id, name: session.user.name })
  if (changed.length) await publishTasksChanged(project.id)
  return createSuccessResponse(changed)
})
