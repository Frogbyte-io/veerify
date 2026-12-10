/**
 * @openapi
 * /api/user/connected-apps:
 *   get:
 *     tags: [Connected apps]
 *     summary: List connected apps
 *     description: "Apps connected through OAuth (for example a ChatGPT dot): scopes, projects and when they were last used. Browser session only (API keys get 403)."
 *     operationId: listConnectedApps
 *     security: [{ cookieAuth: [] }]
 *     responses:
 *       200: { description: "data: connected apps, newest first" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only" }
 */
import { listConnectedApps } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse(await listConnectedApps(session.user.id))
})
