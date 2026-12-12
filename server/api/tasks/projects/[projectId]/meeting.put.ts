/**
 * @openapi
 * /api/tasks/projects/{projectId}/meeting:
 *   put:
 *     tags: [Tasks]
 *     summary: Set up the weekly meeting
 *     description: >
 *       Sets the project's weekly meeting (Stage 12H): its name, weekday (0 = Sunday … 6 = Saturday), time (HH:MM,
 *       24 hours) and IANA time zone, which also decides what "overdue" means on its agenda. Project admins only; the
 *       Tasks tool must be on. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskMeetingSettings
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: projectId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, weekday, time, timeZone]
 *             properties:
 *               name: { type: string, maxLength: 80 }
 *               weekday: { type: integer, minimum: 0, maximum: 6 }
 *               time: { type: string, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }
 *               timeZone: { type: string, example: Europe/Oslo }
 *     responses:
 *       200: { description: The saved settings }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       403: { description: "Not a project admin, or Tasks is off" }
 *       404: { description: Project not found }
 */
import { saveMeetingSettings } from '~/server/services/tasks/meetings'
import { createSuccessResponse } from '~/server/utils/response'
import { requireTasksAccess } from '~/server/utils/task-access'
import { taskMeetingSettingsSchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, project } = await requireTasksAccess(event, { admin: true })
  const body = await validateBody(event, taskMeetingSettingsSchema)
  return createSuccessResponse(await saveMeetingSettings(project, session.user.id, body))
})
