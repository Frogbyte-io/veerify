/**
 * @openapi
 * /api/oauth/requests/{id}/deny:
 *   post:
 *     tags: [Connected apps]
 *     summary: Deny an OAuth authorization request
 *     description: "Returns the URL that tells the app access was denied. Browser session only, same origin."
 *     operationId: denyOAuthAuthorizationRequest
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "data.redirectUrl: where to send the browser" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only, or a cross-site request" }
 *       404: { description: "Unknown request" }
 *       409: { description: "Already answered" }
 *       410: { description: "Expired" }
 */
import { denyAuthorization } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  const redirectUrl = await denyAuthorization(getRouterParam(event, 'id') ?? '', session.user.id)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createSuccessResponse({ redirectUrl })
})
