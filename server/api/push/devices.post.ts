/**
 * @openapi
 * /api/push/devices:
 *   post:
 *     tags: [Notifications]
 *     summary: Register a native app device for push notifications
 *     description: >
 *       Stores the app's Firebase Cloud Messaging token for the caller. Registering the same token again updates it (and moves it to the caller if another account used the device). At most 20 devices are kept per user. Browser session only; personal API keys get 403.
 *     operationId: createPushDevice
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [platform, token]
 *             properties:
 *               platform: { type: string, enum: [android] }
 *               token: { type: string, maxLength: 4096, description: "FCM registration token" }
 *               deviceName: { type: string, maxLength: 120 }
 *               appVersion: { type: string, maxLength: 40 }
 *     responses:
 *       200: { description: "{ id }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot register devices" }
 *       409: { description: "Native push notifications are not configured on this instance" }
 */
import { z } from 'zod'
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { createSuccessResponse } from '~/server/utils/response'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { db } from '~/server/database/drizzle'
import { pushDevice } from '~/server/database/schema/notifications'
import { readFcmConfig } from '~/server/services/fcm'

/** Devices kept per user; the least recently registered beyond this are dropped. */
const MAX_DEVICES_PER_USER = 20

const deviceSchema = z.object({
  platform: z.literal('android'),
  token: z.string().min(1).max(4096).regex(/^\S+$/, 'Invalid token'),
  deviceName: z.string().max(120).optional(),
  appVersion: z.string().max(40).optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  if (!readFcmConfig()) {
    throw createError({ statusCode: 409, statusMessage: 'Push notifications are not configured on this instance' })
  }
  const body = await validateBody(event, deviceSchema)

  const values = {
    userId: session.user.id,
    platform: body.platform,
    deviceName: body.deviceName || null,
    appVersion: body.appVersion || null,
    createdAt: new Date(),
  }
  const [row] = await db
    .insert(pushDevice)
    .values({ id: crypto.randomUUID(), token: body.token, ...values })
    .onConflictDoUpdate({ target: pushDevice.token, set: values })
    .returning({ id: pushDevice.id })

  const keep = await db
    .select({ id: pushDevice.id })
    .from(pushDevice)
    .where(eq(pushDevice.userId, session.user.id))
    .orderBy(desc(pushDevice.createdAt))
    .limit(MAX_DEVICES_PER_USER)
  await db.delete(pushDevice).where(
    and(
      eq(pushDevice.userId, session.user.id),
      notInArray(
        pushDevice.id,
        keep.map((k) => k.id)
      )
    )
  )

  return createSuccessResponse({ id: row!.id })
})
