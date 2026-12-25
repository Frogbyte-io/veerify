/**
 * @openapi
 * /api/push/devices:
 *   delete:
 *     tags: [Notifications]
 *     summary: Remove a native app device from push notifications
 *     description: >
 *       Removes the caller's device with this token. Succeeds when nothing matched. Browser session only; personal API keys get 403.
 *     operationId: deletePushDevice
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token: { type: string, maxLength: 4096 }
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
import { pushDevice } from '~/server/database/schema/notifications'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const body = await validateBody(event, z.object({ token: z.string().min(1).max(4096) }))

  const removed = await db
    .delete(pushDevice)
    .where(and(eq(pushDevice.userId, session.user.id), eq(pushDevice.token, body.token)))
    .returning({ id: pushDevice.id })

  return createSuccessResponse({ removed: removed.length })
})
