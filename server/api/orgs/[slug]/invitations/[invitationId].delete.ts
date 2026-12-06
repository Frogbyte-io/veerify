/**
 * @openapi
 * /api/orgs/{slug}/invitations/{invitationId}:
 *   delete:
 *     tags: [Organizations]
 *     summary: Cancel a pending invitation
 *     description: >
 *       Cancels (revokes) a pending invitation so its link stops working. Owners and admins only; only owners can cancel an invitation for the `owner` role. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: cancelOrganizationInvitation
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
 *         name: invitationId
 *         required: true
 *         description: "Invitation id (from GET /api/orgs/{slug}/invitations)"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "The invitation with status `canceled`" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not an owner or admin, or an admin tried to cancel an owner invitation" }
 *       404: { description: "Organization or invitation not found" }
 *       409: { description: "INVITATION_NOT_PENDING: already accepted, rejected or canceled" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { cancelOrganizationInvitation } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const invitationId = getRouterParam(event, 'invitationId')
  if (!invitationId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invitation id is required'),
    })
  }

  return createSuccessResponse(
    await cancelOrganizationInvitation({ organizationId: org.id, actorId: session.user.id, invitationId })
  )
})
