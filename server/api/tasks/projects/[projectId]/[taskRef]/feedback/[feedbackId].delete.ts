/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/feedback/{feedbackId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Unlink a feedback post from a task
 *     description: >
 *       Removes the link between the task and the feedback post; the post itself is unchanged. Any project
 *       member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: unlinkTaskFeedback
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
 *       - in: path
 *         name: feedbackId
 *         required: true
 *         schema: { type: string, description: "Feedback post id" }
 *     responses:
 *       200: { description: "Unlinked" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project or task not found, or the post is not linked" }
 */
import { unlinkTaskFeedback } from '~/server/services/tasks/feedback-links'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadRouteTask(event)
  const feedbackId = getRouterParam(event, 'feedbackId') ?? ''
  await unlinkTaskFeedback(project.id, task.id, feedbackId, session.user.id)
  await publishTasksChanged(project.id)
  return createSuccessResponse({ feedbackId })
})
