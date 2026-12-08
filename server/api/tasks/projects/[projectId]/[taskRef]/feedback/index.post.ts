/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/feedback:
 *   post:
 *     tags: [Tasks]
 *     summary: Link a feedback post to a task
 *     description: >
 *       Links a feedback post of the task's project. Linking an already linked post changes nothing. Any project
 *       member; the Tasks tool must be on. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: linkTaskFeedback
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [feedbackId]
 *             properties:
 *               feedbackId: { type: string, minLength: 1 }
 *     responses:
 *       201: { description: "Linked; returns the task's linked feedback posts: id, title, status, voteCount, productId" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, task or feedback post not found (posts of other projects are not found)" }
 */
import { z } from 'zod'
import { linkTaskFeedback, listTaskFeedback } from '~/server/services/tasks/feedback-links'
import { createSuccessResponse } from '~/server/utils/response'
import { publishTasksChanged } from '~/server/utils/task-realtime'
import { loadRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

const linkFeedbackSchema = z.object({ feedbackId: z.string().min(1) })

export default defineEventHandler(async (event) => {
  const { session, project, task } = await loadRouteTask(event)
  const { feedbackId } = await validateBody(event, linkFeedbackSchema)
  if (await linkTaskFeedback(project.id, task.id, feedbackId, session.user.id)) await publishTasksChanged(project.id)
  setResponseStatus(event, 201)
  return createSuccessResponse(await listTaskFeedback(project.id, task.id))
})
