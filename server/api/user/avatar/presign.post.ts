/**
 * @openapi
 * /api/user/avatar/presign:
 *   post:
 *     tags: [User]
 *     summary: Presign my avatar upload
 *     description: >
 *       Creates a short-lived upload target for the caller's avatar (JPEG, PNG or WebP, at most 2 MB). Upload the file to `uploadUrl` with the returned method and headers, then pass `uploadId` to PUT /api/user/avatar. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: presignUserAvatar
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [filename, contentType, sizeBytes]
 *             properties:
 *               filename: { type: string, minLength: 1, maxLength: 255 }
 *               contentType: { type: string, minLength: 1, maxLength: 100, description: "image/jpeg, image/png or image/webp" }
 *               sizeBytes: { type: integer, minimum: 1, description: "At most 2 MB" }
 *     responses:
 *       200: { description: "{ uploadId, uploadUrl, method, headers, expiresAt }" }
 *       400: { description: "Validation failed or unsupported image type or size" }
 *       401: { description: "Not authenticated" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { presignUserAvatar } from '~/server/services/user-avatar'

const presignSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const body = await validateBody(event, presignSchema)
  return createSuccessResponse(await presignUserAvatar(session.user.id, body))
})
