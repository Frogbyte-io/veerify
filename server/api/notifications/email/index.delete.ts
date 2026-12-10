/**
 * @openapi
 * /api/notifications/email:
 *   delete:
 *     tags: [Notifications]
 *     summary: Send notification emails to the account email again
 *     description: "Removes the other address (and any address waiting for its code). Not available to API key principals."
 *     operationId: resetNotificationEmail
 *     responses:
 *       200: { description: "The new state" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Requires signing in directly" }
 */
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { loadNotificationEmailState, resetNotificationEmail } from '~/server/services/notification-email/address'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  await resetNotificationEmail(session.user.id)
  return createSuccessResponse(await loadNotificationEmailState(session.user.id))
})
