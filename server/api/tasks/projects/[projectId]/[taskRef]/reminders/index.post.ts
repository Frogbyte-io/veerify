/**
 * @openapi
 * /api/tasks/projects/{projectId}/{taskRef}/reminders:
 *   post:
 *     tags: [Tasks]
 *     summary: Remind me about a task
 *     description: >
 *       Adds a reminder for the caller at `remindAt` (in the future; at most 20 pending per person and task). The
 *       reminder job sends it as an in-app notification within about 5 minutes of that time, unless the task is Done or
 *       deleted by then. Any project member (or the owner of a personal task); the Tasks tool must be on. Requires
 *       authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: createTaskReminder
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [remindAt]
 *             properties:
 *               remindAt: { type: string, format: date-time, description: "ISO date and time with offset" }
 *     responses:
 *       201: { description: "The reminder: id, remindAt" }
 *       400: { description: "Validation failed, a time in the past, or too many reminders" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "No access to this project, or Tasks is off" }
 *       404: { description: "Project, task or reminder not found" }
 */
import { addTaskReminder } from '~/server/services/tasks/custom-reminders'
import { createSuccessResponse } from '~/server/utils/response'
import { createTaskReminderSchema } from '~/server/utils/task-input'
import { loadSpaceRouteTask } from '~/server/utils/task-route'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, space, task } = await loadSpaceRouteTask(event)
  const body = await validateBody(event, createTaskReminderSchema)
  const reminder = await addTaskReminder(space, task.id, session.user.id, body.remindAt)
  setResponseStatus(event, 201)
  return createSuccessResponse(reminder)
})
