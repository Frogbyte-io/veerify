/**
 * @openapi
 * /api/user/avatar/critter:
 *   put:
 *     tags: [User]
 *     summary: Use a critter as my avatar
 *     description: >
 *       Makes the critter drawn from `seed` in `finish` the caller's avatar (Settings → Profile → Pick a critter). A
 *       previous uploaded photo is deleted; an image from GitHub sign-in is only replaced. Requires authentication: a
 *       session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: setUserCritterAvatar
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [seed]
 *             properties:
 *               seed: { type: string, pattern: "^[a-z0-9]{4,24}$", description: "Any 4 to 24 lowercase letters and digits" }
 *               finish: { type: string, enum: [flat, clay, vinyl], default: flat }
 *     responses:
 *       200: { description: "{ user: { id, name, email, image } }" }
 *       400: { description: "Invalid seed or finish" }
 *       401: { description: "Not authenticated" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { CRITTER_FINISHES } from '~/lib/critter-avatar'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'
import { setUserCritterAvatar } from '~/server/services/user-avatar'

const bodySchema = z.object({
  seed: z.string().regex(/^[a-z0-9]{4,24}$/),
  finish: z.enum(CRITTER_FINISHES).default('flat'),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const { seed, finish } = await validateBody(event, bodySchema)
  return createSuccessResponse({ user: await setUserCritterAvatar(session.user.id, seed, finish) })
})
