/**
 * @openapi
 * /api/oauth/requests/{id}:
 *   get:
 *     tags: [Connected apps]
 *     summary: Read a pending OAuth authorization request
 *     description: "What the consent screen shows: the app (name, verified host or not verified, redirect hosts), the requested scopes and the projects the signed-in user can include. Browser session only (API keys get 403)."
 *     operationId: getOAuthAuthorizationRequest
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "The request" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only" }
 *       404: { description: "Unknown request" }
 *       409: { description: "Already answered" }
 *       410: { description: "Expired" }
 */
import { getConsentRequest } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse(await getConsentRequest(getRouterParam(event, 'id') ?? '', session.user.id))
})
