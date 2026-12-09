/**
 * @openapi
 * /api/onboarding/joinable-workspace:
 *   get:
 *     tags: [Organizations]
 *     summary: Workspace the caller can join by email domain
 *     description: >
 *       Returns the workspace that claims the domain of the caller's own email address, so onboarding can offer to join it. Null (not an error) when the caller is already in a workspace, their domain is not claimed, or they were removed from that workspace. `requiresVerification` is true while the caller's email is not verified; joining needs a verified address. `isFull` is true when the workspace has reached its member limit; joining then fails until an admin makes room.
 *       Requires a browser session; personal API keys get 403.
 *     operationId: getJoinableWorkspace
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "{ workspace: { id, slug, name, logo, memberCount, requiresVerification, isFull } | null }" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API keys cannot use this endpoint" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { findJoinableWorkspace } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  // Named so this one-shot lookup for unverified sessions stays at 60/min, not the read bucket.
  await requireRateLimit(event, { ...rateLimits.standard, identifier: 'onboarding-joinable-workspace' })

  return createSuccessResponse({ workspace: await findJoinableWorkspace(session.user.id) })
})
