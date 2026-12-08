/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/reminders/{reminderId}:
 *   delete:
 *     tags: [Tasks]
 *     summary: Delete my reminder
 *     description: >
 *       Removes one of the caller's pending reminders on the task. Any project member (or the owner of a personal task); the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteTaskReminder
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
 *       - in: path
 *         name: reminderId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "Deleted" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, task or reminder not found" }
 */
import { deleteTaskReminder } from '~/server/services/tasks/custom-reminders'
import { createSuccessResponse } from '~/server/utils/response'
import { loadSpaceRouteTask } from '~/server/utils/task-route'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  await deleteTaskReminder(space, task.id, session.user.id, getRouterParam(event, 'reminderId') ?? '')
  return createSuccessResponse({ deleted: true })
})
