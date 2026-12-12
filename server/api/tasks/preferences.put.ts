/**
 * @openapi
 * /api/tasks/preferences:
 *   put:
 *     tags: [Tasks]
 *     summary: Update your Tasks preferences
 *     description: >
 *       Replaces the given fields; omitted fields keep their value. `projectLayout`: the layout a project's Tasks opens
 *       with. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateTaskPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               projectLayout: { type: string, enum: [list, board, people, timeline] }
 *     responses:
 *       200: { description: "The preferences after the update" }
 *       400: { description: Validation failed }
 *       401: { description: Not authenticated }
 */
import { z } from 'zod'
import { VIEW_LAYOUTS } from '~/lib/task-view-config'
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { saveTaskPreferences } from '~/server/utils/task-preferences'
import { validateBody } from '~/server/utils/validation'

const schema = z.object({ projectLayout: z.enum(VIEW_LAYOUTS).optional() }).strict()

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, schema)
  return createSuccessResponse(await saveTaskPreferences(session.user.id, body))
})
