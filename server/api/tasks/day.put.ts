/**
 * @openapi
 * /api/tasks/day:
 *   put:
 *     tags: [Tasks]
 *     summary: Set the tasks picked for a day (Plan my day)
 *     description: >
 *       Replaces the caller's picks for one calendar day (at most 20, in order; an empty list clears the day). Every
 *       task must be a live task the caller can open in the active workspace, or their own personal task (404
 *       otherwise). Picks of earlier days are not carried over. Requires authentication: a session cookie or a
 *       personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setTaskDayPicks
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [day, taskIds]
 *             properties:
 *               day: { type: string, format: date, description: "The caller's calendar date today (within a day of UTC)" }
 *               taskIds: { type: array, maxItems: 20, items: { type: string } }
 *     responses:
 *       200: { description: "`{ day, tasks }`: the day's picks after the change" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 *       404: { description: A task is not one the caller can open }
 *       409: { description: No workspace yet }
 */
import { z } from 'zod'
import { DAY_PICKS_MAX, listDayPicks, setDayPicks } from '~/server/services/tasks/day-picks'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskDaySchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

const schema = z.object({
  day: taskDaySchema,
  taskIds: z.array(z.string().trim().min(1).max(200)).max(DAY_PICKS_MAX),
})

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, schema)
  await setDayPicks(organizationId, session.user.id, body.day, body.taskIds)
  return createSuccessResponse({ day: body.day, tasks: await listDayPicks(organizationId, session.user.id, body.day) })
})
