/**
 * @openapi
 * /api/notifications/email:
 *   get:
 *     tags: [Notifications]
 *     summary: Get the notification email address
 *     description: "Where notification emails go: the account email (while verified) unless another confirmed address is set. Requires authentication: a session cookie or a personal API key."
 *     operationId: getNotificationEmail
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "accountEmail, accountEmailVerified, address (another confirmed address or null), pendingAddress (waiting for its code or null), deliverTo (where emails go now, or null)" }
 *       401: { description: "Not authenticated" }
 *       404: { description: "User not found" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { loadNotificationEmailState } from '~/server/services/notification-email/address'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const state = await loadNotificationEmailState(session.user.id)
  if (!state) {
    throw createError({
      statusCode: 404,
      statusMessage: 'User not found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'User not found'),
    })
  }
  return createSuccessResponse(state)
})
