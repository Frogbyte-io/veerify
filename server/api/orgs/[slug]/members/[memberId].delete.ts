/**
 * @openapi
 * /api/orgs/{slug}/members/{memberId}:
 *   delete:
 *     tags: [Organizations]
 *     summary: Remove a member from the workspace
 *     description: >
 *       Removes a member from the organization (workspace); they lose access to all of its projects. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       Owners can remove anyone, including other owners and themselves, but never the last owner (409 `LAST_OWNER`). Admins can only remove plain members.
 *     operationId: removeOrganizationMember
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
 *         name: memberId
 *         required: true
 *         description: "Member id (`id` from GET /api/orgs/{slug}/members, not the user id)"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "The removed member: { id, userId, organizationId, role, name, email }" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller may not remove this member" }
 *       404: { description: "Organization or member not found" }
 *       409: { description: "LAST_OWNER: the workspace would be left without an owner" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { removeOrganizationMember } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const memberId = getRouterParam(event, 'memberId')
  if (!memberId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Member id is required'),
    })
  }

  return createSuccessResponse(
    await removeOrganizationMember({ organizationId: org.id, actorId: session.user.id, memberId })
  )
})
