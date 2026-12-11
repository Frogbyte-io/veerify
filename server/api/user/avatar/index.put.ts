/**
 * @openapi
 * /api/user/avatar:
 *   put:
 *     tags: [User]
 *     summary: Set my avatar
 *     description: >
 *       Makes an upload from POST /api/user/avatar/presign the caller's avatar, cropped to a 256×256 square. A previous uploaded avatar is deleted; an image from GitHub sign-in is only replaced. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setUserAvatar
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [uploadId]
 *             properties:
 *               uploadId: { type: string, maxLength: 3000, description: "uploadId from the presign endpoint" }
 *     responses:
 *       200: { description: "{ user: { id, name, email, image } }" }
 *       400: { description: "Invalid, expired or foreign upload, or not an image" }
 *       401: { description: "Not authenticated" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { setUserAvatarFromUpload } from '~/server/services/user-avatar'

const bodySchema = z.object({ uploadId: z.string().trim().min(1).max(3000) })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const { uploadId } = await validateBody(event, bodySchema)
  return createSuccessResponse({ user: await setUserAvatarFromUpload(session.user.id, uploadId) })
})
