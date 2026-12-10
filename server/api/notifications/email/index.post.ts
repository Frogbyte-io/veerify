/**
 * @openapi
 * /api/notifications/email:
 *   post:
 *     tags: [Notifications]
 *     summary: Set the notification email address
 *     description: "The account email is used right away. Any other address gets a 6-digit code (valid 30 minutes, one per minute) and is used once the code is confirmed. Not available to API key principals."
 *     operationId: setNotificationEmail
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email, maxLength: 254 }
 *     responses:
 *       200: { description: "status 'account' (using the account email) or 'code_sent', and the new state" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Requires signing in directly" }
 *       429: { description: "A code was sent less than a minute ago, or more than 10 requests in an hour" }
 *       502: { description: "The code email could not be sent" }
 */
import { z } from 'zod'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { loadNotificationEmailState, requestNotificationEmail } from '~/server/services/notification-email/address'

const bodySchema = z.object({ email: z.string().trim().email().max(254) })

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  await requireRateLimit(event, {
    maxRequests: 10,
    windowSeconds: 3600,
    identifier: 'notification-email',
    subject: session.user.id,
  })
  const { email } = await validateBody(event, bodySchema)
  const status = await requestNotificationEmail(session.user.id, email, (statusCode, statusMessage) => {
    throw createError({ statusCode, statusMessage })
  })
  return createSuccessResponse({ status, ...(await loadNotificationEmailState(session.user.id)) })
})
