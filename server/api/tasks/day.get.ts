/**
 * @openapi
 * /api/tasks/day:
 *   get:
 *     tags: [Tasks]
 *     summary: Tasks picked for a day (Plan my day)
 *     description: >
 *       The caller's picks for one calendar day (My focus's Today group), in pick order, as task objects like
 *       `GET /api/tasks/list` returns them. Only tasks the caller can still open in the active workspace and their own
 *       personal tasks are returned; picks are per day and never carried over. Requires authentication: a session
 *       cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskDayPicks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: day
 *         required: true
 *         schema: { type: string, format: date, description: "The caller's calendar date today (within a day of UTC)" }
 *     responses:
 *       200: { description: "`{ day, tasks }`" }
 *       400: { description: Invalid day }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { z } from 'zod'
import { assertPlausibleDay, listDayPicks } from '~/server/services/tasks/day-picks'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskDaySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const { day } = validateQuery(event, z.object({ day: taskDaySchema }))
  assertPlausibleDay(day)
  return createSuccessResponse({ day, tasks: await listDayPicks(organizationId, session.user.id, day) })
})
