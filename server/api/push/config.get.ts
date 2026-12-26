/**
 * @openapi
 * /api/push/config:
 *   get:
 *     tags: [Notifications]
 *     summary: Get push configuration
 *     description: >
 *       Whether this instance can send Web Push notifications, the VAPID public key browsers subscribe with, and whether it can push to the native app (FCM). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getPushConfig
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "{ enabled: boolean, publicKey: string | null, native: { android: boolean } }" }
 *       401: { description: "Not authenticated" }
 */
import { createSuccessResponse } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { readPushConfig } from '~/server/services/push'
import { readFcmConfig } from '~/server/services/fcm'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const config = readPushConfig()
  return createSuccessResponse({
    enabled: Boolean(config),
    publicKey: config?.publicKey ?? null,
    native: { android: Boolean(readFcmConfig()) },
  })
})
