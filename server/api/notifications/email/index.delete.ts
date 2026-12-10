/**
 * @openapi
 * /api/notifications/email:
 *   delete:
 *     tags: [Notifications]
 *     summary: Send notification emails to the account email again
 *     description: "Removes the other address (and any address waiting for its code). With pending=true, drops only the address waiting for its code and keeps the confirmed one. Not available to API key principals."
 *     operationId: resetNotificationEmail
 *     parameters:
 *       - in: query
 *         name: pending
 *         required: false
 *         schema: { type: boolean }
 *         description: "true: cancel only the address waiting for its code"
 *     responses:
 *       200: { description: "The new state" }
 *       400: { description: "pending is not true or false" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Requires signing in directly" }
 */
import { z } from 'zod'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateQuery } from '~/server/utils/validation'
import {
  cancelPendingNotificationEmail,
  loadNotificationEmailState,
  resetNotificationEmail,
} from '~/server/services/notification-email/address'

// Anything other than true/false is refused, so a typo never removes the confirmed address.
const querySchema = z.object({ pending: z.enum(['true', 'false']).optional() })

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const { pending } = validateQuery(event, querySchema)
  if (pending === 'true') await cancelPendingNotificationEmail(session.user.id)
  else await resetNotificationEmail(session.user.id)
  return createSuccessResponse(await loadNotificationEmailState(session.user.id))
})
