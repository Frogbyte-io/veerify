/**
 * @openapi
 * /api/invitations/{id}/accept:
 *   post:
 *     tags: [Organizations]
 *     summary: Accept a workspace invitation
 *     description: >
 *       Accepts a pending invitation sent to the caller's email address: the caller becomes a member of the workspace with the invitation's role, the invitation is marked accepted and a signup-domain removal block for that workspace is lifted. Then the workspace becomes the session's active workspace (and its first project the active project); when that switch fails the accept still succeeds with `project: null`.
 *       One workspace per person: the caller must be in no workspace. This replaces Better-Auth's `/api/auth/organization/accept-invitation`, which is refused.
 *       Requires a browser session; personal API keys get 403.
 *     operationId: acceptOrganizationInvitation
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: "Invitation id (the `id` in the invitation link)"
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ organization: { id, slug, name }, member: { id, organizationId, userId, role }, project: project summary | null }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "FORBIDDEN (personal API key, or a cross-site or same-site request: Sec-Fetch-Site / Origin check) or NOT_INVITATION_RECIPIENT (sent to another address) (see data.code)" }
 *       404: { description: "INVITATION_NOT_FOUND: unknown, already used or canceled" }
 *       409: { description: "EMAIL_ALREADY_IN_ORG or MEMBERSHIP_LIMIT_REACHED (see data.code)" }
 *       410: { description: "INVITATION_EXPIRED" }
 *       429: { description: "Rate limit exceeded" }
 */
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { acceptOrganizationInvitation } from '~/server/services/organization-membership'
import { activateJoinedWorkspace } from '~/server/utils/activate-joined-workspace'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  // Cookie-authenticated membership write: refuse cross-site and same-site (workspace subdomain) requests.
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  await requireRateLimit(event, rateLimits.standard)
  const invitationId = getRouterParam(event, 'id')
  if (!invitationId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invitation id is required'),
    })
  }

  const accepted = await acceptOrganizationInvitation({ invitationId, userId: session.user.id })
  const project = await activateJoinedWorkspace(session, accepted.organization.id)

  return createSuccessResponse({ organization: accepted.organization, member: accepted.member, project })
})
