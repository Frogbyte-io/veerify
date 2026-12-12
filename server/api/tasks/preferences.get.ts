/**
 * @openapi
 * /api/tasks/preferences:
 *   get:
 *     tags: [Tasks]
 *     summary: Your Tasks preferences
 *     description: >
 *       `projectLayout`: the layout a project's Tasks opens with (the last one used there; `board` until one is used).
 *       Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getTaskPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "`{ projectLayout: list|board|people|timeline }`" }
 *       401: { description: Not authenticated }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { loadTaskPreferences } from '~/server/utils/task-preferences'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  return createSuccessResponse(await loadTaskPreferences(session.user.id))
})
