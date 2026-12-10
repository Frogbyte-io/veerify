/**
 * @openapi
 * /api/notifications/email/confirm:
 *   post:
 *     tags: [Notifications]
 *     summary: Confirm the notification email address
 *     description: "Checks the 6-digit code mailed to the pending address and starts sending notification emails there. Five wrong codes end the attempt. Not available to API key principals."
 *     operationId: confirmNotificationEmail
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, pattern: "^[0-9]{6}$" }
 *     responses:
 *       200: { description: "The new state" }
 *       400: { description: "Wrong, expired or missing code" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Requires signing in directly" }
 */
import { z } from 'zod'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { confirmNotificationEmail, loadNotificationEmailState } from '~/server/services/notification-email/address'

const bodySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
})

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const { code } = await validateBody(event, bodySchema)
  await confirmNotificationEmail(session.user.id, code, (statusCode, statusMessage) => {
    throw createError({ statusCode, statusMessage })
  })
  return createSuccessResponse(await loadNotificationEmailState(session.user.id))
})
