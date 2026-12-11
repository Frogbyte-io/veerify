/**
 * @openapi
 * /api/user/avatar:
 *   delete:
 *     tags: [User]
 *     summary: Remove my photo
 *     description: >
 *       Removes the caller's photo and goes back to their default critter. An uploaded avatar is deleted; an image from GitHub sign-in is only unlinked. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: removeUserAvatar
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "{ user: { id, name, email, image } }" }
 *       401: { description: "Not authenticated" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { removeUserAvatar } from '~/server/services/user-avatar'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  return createSuccessResponse({ user: await removeUserAvatar(session.user.id) })
})
