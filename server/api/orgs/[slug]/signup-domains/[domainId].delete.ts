/**
 * @openapi
 * /api/orgs/{slug}/signup-domains/{domainId}:
 *   delete:
 *     tags: [Organizations]
 *     summary: Remove a signup domain
 *     description: >
 *       Removes a claimed signup domain. This stops future joins through it; people who already joined stay members. Owners and admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: deleteOrganizationSignupDomain
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Organization (workspace) slug"
 *         schema: { type: string }
 *       - in: path
 *         name: domainId
 *         required: true
 *         description: "Signup domain id (from GET /api/orgs/{slug}/signup-domains)"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ id } of the removed domain" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not an owner or admin" }
 *       404: { description: "Organization or signup domain not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { removeSignupDomain } from '~/server/services/organization-signup-domains'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const domainId = getRouterParam(event, 'domainId')
  if (!domainId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Signup domain id is required'),
    })
  }

  return createSuccessResponse(await removeSignupDomain({ organizationId: org.id, actorId: session.user.id, domainId }))
})
