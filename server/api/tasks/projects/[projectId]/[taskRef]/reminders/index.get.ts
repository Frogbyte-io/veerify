/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/reminders:
 *   get:
 *     tags: [Tasks]
 *     summary: List my reminders on a task
 *     description: >
 *       The caller's own pending reminders on the task (nobody sees anyone else's), soonest first. Any project member (or the owner of a personal task); the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskReminders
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
 *       200: { description: "Array of reminders: id, remindAt (ISO instant)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, task or reminder not found" }
 */
import { listMyTaskReminders } from '~/server/services/tasks/custom-reminders'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, task } = await loadSpaceRouteTask(event)
  return createSuccessResponse(await listMyTaskReminders(task.id, session.user.id))
})
