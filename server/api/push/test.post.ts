/**
 * @openapi
 * /api/push/test:
 *   post:
 *     tags: [Notifications]
 *     summary: Send a test push notification
 *     description: >
 *       Sends a test notification to the caller's browser with this endpoint or native app device with this token (every device when both are omitted), even when the push preference is off. Browser session only; personal API keys get 403.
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
 *               endpoint: { type: string, description: "PushSubscription.endpoint of the browser to test. Not with deviceToken." }
 *               deviceToken: { type: string, description: "FCM token of the native app device to test. Not with endpoint." }
 *     responses:
 *       200: { description: "{ sent: number, total: number }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot send test pushes" }
 *       409: { description: "Push notifications of this kind are not configured on this instance" }
 */
import { z } from 'zod'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { readPushConfig, sendPushToUser } from '~/server/services/push'
import { readFcmConfig } from '~/server/services/fcm'

const testSchema = z
  .object({
    endpoint: z.string().min(1).max(2048).optional(),
    deviceToken: z.string().min(1).max(4096).optional(),
  })
  .refine((body) => !(body.endpoint && body.deviceToken), 'Send either endpoint or deviceToken, not both')
  .nullish()

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const body = await validateBody(event, testSchema)
  const web = Boolean(readPushConfig())
  const native = Boolean(readFcmConfig())
  const configured = body?.endpoint ? web : body?.deviceToken ? native : web || native
  if (!configured) {
    throw createError({ statusCode: 409, statusMessage: 'Push notifications are not configured on this instance' })
  }
  const result = await sendPushToUser(
    session.user.id,
    {
      title: 'Test notification',
      body: 'Push notifications are working on this device.',
      link: '/settings?tab=notifications',
      tag: 'veerify-test',
    },
    { force: true, endpoint: body?.endpoint, deviceToken: body?.deviceToken }
  )
  return createSuccessResponse(result)
})
