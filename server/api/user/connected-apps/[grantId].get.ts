/**
 * @openapi
 * /api/user/connected-apps/{grantId}:
 *   get:
 *     tags: [Connected apps]
 *     summary: Read one connected app for changing it
 *     description: "The app, its current permissions and projects, and every project the user could add. Browser session only (API keys get 403)."
 *     operationId: getConnectedApp
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: grantId, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "The connected app" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only" }
 *       404: { description: "No such connected app" }
 */
import { getConnectedAppForEdit } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse(await getConnectedAppForEdit(session.user.id, getRouterParam(event, 'grantId') ?? ''))
})
