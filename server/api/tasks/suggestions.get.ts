/**
 * @openapi
 * /api/tasks/suggestions:
 *   get:
 *     tags: [Tasks]
 *     summary: Suggested for you (My focus)
 *     description: >
 *       Up to 6 tasks worth doing next, computed on read, each with why: `waited_on` (yours, and an open task assigned
 *       to someone else needs it), `due` (yours, due within 5 days or overdue and not started), `grab` (ready and
 *       unassigned, at most 3, in projects where you have an open assignment or finished a task in the last 30 days).
 *       Active workspace plus personal tasks; Waiting, blocked and done tasks, tasks picked for `today` in this
 *       workspace and those dismissed with the same `reasonKey` are left out. `action`: `today` (add to the day) or `take`
 *       (assign yourself, then add to the day). Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listTaskSuggestions
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: today
 *         required: true
 *         schema: { type: string, format: date, description: "The caller's calendar date (within a day of UTC)" }
 *       - in: query
 *         name: exclude
 *         required: false
 *         schema: { type: string, enum: [mine], description: "`mine` leaves out your own tasks (waited_on, due): only tasks nobody is on" }
 *     responses:
 *       200: { description: "`{ suggestions: [{ task, kind: waited_on|due|grab, reason, reasonKey, action: today|take }] }`" }
 *       400: { description: Invalid date }
 *       401: { description: Not authenticated }
 *       409: { description: No workspace yet }
 */
import { z } from 'zod'
import { assertPlausibleDay } from '~/server/services/tasks/day-picks'
import { listSuggestions } from '~/server/services/tasks/suggestions'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'
import { taskDaySchema } from '~/server/utils/task-input'
import { validateQuery } from '~/server/utils/validation'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  const { today, exclude } = validateQuery(
    event,
    z.object({ today: taskDaySchema, exclude: z.enum(['mine']).optional() })
  )
  assertPlausibleDay(today)
  const suggestions = await listSuggestions(organizationId, session.user.id, today, { othersOnly: exclude === 'mine' })
  return createSuccessResponse({ suggestions })
})
