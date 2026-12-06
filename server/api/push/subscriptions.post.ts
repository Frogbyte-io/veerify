/**
 * @openapi
 * /api/push/subscriptions:
 *   post:
 *     tags: [Notifications]
 *     summary: Subscribe this device to push notifications
 *     description: >
 *       Stores a browser PushSubscription for the caller. Re-subscribing the same endpoint updates it (and moves it to the caller if another account used the device). Browser session only; personal API keys get 403.
 *     operationId: createPushSubscription
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [endpoint, keys]
 *             properties:
 *               endpoint: { type: string, description: "Push service URL from PushSubscription.endpoint" }
 *               keys:
 *                 type: object
 *                 required: [p256dh, auth]
 *                 properties:
 *                   p256dh: { type: string }
 *                   auth: { type: string }
 *     responses:
 *       200: { description: "{ id }" }
 *       400: { description: "Validation failed, or the endpoint is not a known push service" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot register devices" }
 *       409: { description: "Push notifications are not configured on this instance" }
 */
import { z } from 'zod'
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { createSuccessResponse } from '~/server/utils/response'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { db } from '~/server/database/drizzle'
import { pushSubscription } from '~/server/database/schema/notifications'
import { isAllowedPushEndpoint, readPushConfig } from '~/server/services/push'

/** Devices kept per user; the least recently registered beyond this are dropped. */
const MAX_SUBSCRIPTIONS_PER_USER = 20

const base64url = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+=*$/)

/** Decoded byte length of a base64url string. */
const byteLength = (value: string) => Buffer.from(value, 'base64url').length

const subscriptionSchema = z.object({
  endpoint: z.string().max(2048),
  // An uncompressed P-256 public key (65 bytes) and a 16-byte auth secret (RFC 8291).
  keys: z.object({
    p256dh: base64url.refine((v) => byteLength(v) === 65, 'Invalid p256dh key'),
    auth: base64url.refine((v) => byteLength(v) === 16, 'Invalid auth secret'),
  }),
})

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  if (!readPushConfig()) {
    throw createError({ statusCode: 409, statusMessage: 'Push notifications are not configured on this instance' })
  }
  const body = await validateBody(event, subscriptionSchema)
  if (!isAllowedPushEndpoint(body.endpoint)) {
    throw createError({ statusCode: 400, statusMessage: 'Unsupported push service' })
  }

  const userAgent = (getHeader(event, 'user-agent') || '').slice(0, 512) || null
  const now = new Date()
  const [row] = await db
    .insert(pushSubscription)
    .values({
      id: crypto.randomUUID(),
      userId: session.user.id,
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscription.endpoint,
      set: { userId: session.user.id, p256dh: body.keys.p256dh, auth: body.keys.auth, userAgent, createdAt: now },
    })
    .returning({ id: pushSubscription.id })

  const keep = await db
    .select({ id: pushSubscription.id })
    .from(pushSubscription)
    .where(eq(pushSubscription.userId, session.user.id))
    .orderBy(desc(pushSubscription.createdAt))
    .limit(MAX_SUBSCRIPTIONS_PER_USER)
  await db.delete(pushSubscription).where(
    and(
      eq(pushSubscription.userId, session.user.id),
      notInArray(
        pushSubscription.id,
        keep.map((k) => k.id)
      )
    )
  )

  return createSuccessResponse({ id: row!.id })
})
