/**
 * @openapi
 * /api/push/subscriptions:
 *   delete:
 *     tags: [Notifications]
 *     summary: Unsubscribe a device from push notifications
 *     description: >
 *       Removes the caller's subscription with this endpoint. Succeeds when nothing matched. Browser session only; personal API keys get 403.
 *     operationId: deletePushSubscription
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [endpoint]
 *             properties:
 *               endpoint: { type: string }
 *     responses:
 *       200: { description: "{ removed: number }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot manage devices" }
 */
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { createSuccessResponse } from '~/server/utils/response'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { db } from '~/server/database/drizzle'
import { pushSubscription } from '~/server/database/schema/notifications'

const schema = z.object({ endpoint: z.string().min(1).max(2048) })

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const body = await validateBody(event, schema)
  const removed = await db
    .delete(pushSubscription)
    .where(and(eq(pushSubscription.userId, session.user.id), eq(pushSubscription.endpoint, body.endpoint)))
    .returning({ id: pushSubscription.id })
  return createSuccessResponse({ removed: removed.length })
})
