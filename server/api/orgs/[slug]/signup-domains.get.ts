/**
 * @openapi
 * /api/orgs/{slug}/signup-domains:
 *   get:
 *     tags: [Organizations]
 *     summary: List signup domains
 *     description: >
 *       Lists the mail domains this workspace has claimed. People who sign up with a verified address on one of them can join the workspace as members. Also returns `notifyAdmins`, whether owners and admins are notified when someone joins this way (default true). Owners and admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: listOrganizationSignupDomains
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Organization (workspace) slug"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ domains: Array of { id, domain, createdAt, createdBy: { id, name } | null }, notifyAdmins }" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not an owner or admin" }
 *       404: { description: "Organization not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { listSignupDomains } from '~/server/services/organization-signup-domains'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)

  return createSuccessResponse(await listSignupDomains({ organizationId: org.id, actorId: session.user.id }))
})
