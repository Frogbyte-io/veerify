/**
 * @openapi
 * /api/tasks/day/picks:
 *   post:
 *     tags: [Tasks]
 *     summary: Add a task to a day (Today)
 *     description: >
 *       Adds one task to the caller's picks for the day (My focus's Today, a suggestion's Today or Take it). A task
 *       already picked stays where it is. At most 20 picks a day. The task must be a live task the caller can open in
 *       the active workspace, or their own personal task. Requires authentication: a session cookie or a personal API
 *       key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: addTaskDayPick
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [day, taskId]
 *             properties:
 *               day: { type: string, format: date, description: "The caller's calendar date today (within a day of UTC)" }
 *               taskId: { type: string }
 *     responses:
 *       200: { description: "`{ day, tasks }`: the day's picks after the change" }
 *       400: { description: Validation failed or the day is full }
 *       401: { description: Not authenticated }
 *       404: { description: The task is not one the caller can open }
 *       409: { description: No workspace yet }
 */
import { z } from 'zod'
import { addDayPick, listDayPicks } from '~/server/services/tasks/day-picks'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskDaySchema } from '~/server/utils/task-input'
import { validateBody } from '~/server/utils/validation'

const schema = z.object({ day: taskDaySchema, taskId: z.string().trim().min(1).max(200) })

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const body = await validateBody(event, schema)
  await addDayPick(organizationId, session.user.id, body.day, body.taskId)
  return createSuccessResponse({ day: body.day, tasks: await listDayPicks(organizationId, session.user.id, body.day) })
})
