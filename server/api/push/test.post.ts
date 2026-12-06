/**
 * @openapi
 * /api/push/test:
 *   post:
 *     tags: [Notifications]
 *     summary: Send a test push notification
 *     description: >
 *       Sends a test notification to the caller's device with this endpoint (every device when omitted), even when the push preference is off. Browser session only; personal API keys get 403.
 *     operationId: sendTestPush
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               endpoint: { type: string, description: "PushSubscription.endpoint of the device to test" }
 *     responses:
 *       200: { description: "{ sent: number, total: number }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot send test pushes" }
 *       409: { description: "Push notifications are not configured on this instance" }
 */
import { z } from 'zod'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { readPushConfig, sendPushToUser } from '~/server/services/push'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  if (!readPushConfig()) {
    throw createError({ statusCode: 409, statusMessage: 'Push notifications are not configured on this instance' })
  }
  const body = await validateBody(event, z.object({ endpoint: z.string().min(1).max(2048).optional() }).nullish())
  const result = await sendPushToUser(
    session.user.id,
    {
      title: 'Test notification',
      body: 'Push notifications are working on this device.',
      link: '/settings?tab=notifications',
      tag: 'veerify-test',
    },
    { force: true, endpoint: body?.endpoint }
  )
  return createSuccessResponse(result)
})
