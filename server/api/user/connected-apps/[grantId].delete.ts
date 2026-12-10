/**
 * @openapi
 * /api/user/connected-apps/{grantId}:
 *   delete:
 *     tags: [Connected apps]
 *     summary: Disconnect an app
 *     description: "Revokes the connection and every token issued under it; the app's next call fails with 401. Browser session only (API keys get 403)."
 *     operationId: disconnectConnectedApp
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - { name: grantId, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "Disconnected" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Browser session only" }
 *       404: { description: "No such connected app" }
 */
import { revokeConnectedApp } from '~/server/services/oauth/flow'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const revoked = await revokeConnectedApp(session.user.id, getRouterParam(event, 'grantId') ?? '')
  if (!revoked) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No such connected app'),
    })
  }
  return createSuccessResponse({ disconnected: true })
})
