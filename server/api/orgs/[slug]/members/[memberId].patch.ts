/**
 * @openapi
 * /api/orgs/{slug}/members/{memberId}:
 *   patch:
 *     tags: [Organizations]
 *     summary: Change a member's workspace role
 *     description: >
 *       Sets a member's organization (workspace) role to `member`, `admin` or `owner`. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       Owners can change anyone, including promoting to or demoting from `owner` and their own role, but a workspace always keeps at least one owner (409 `LAST_OWNER`). Admins can only switch plain members between `member` and `admin`; they cannot change admins or owners or grant `owner`. Project roles are separate (`/api/projects/{slug}/members`).
 *     operationId: updateOrganizationMemberRole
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
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role]
 *             properties:
 *               role: { type: string, enum: [member, admin, owner] }
 *     responses:
 *       200: { description: "{ id, userId, organizationId, role, previousRole, name, email }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller may not change this member or grant this role" }
 *       404: { description: "Organization or member not found" }
 *       409: { description: "LAST_OWNER: the workspace would be left without an owner" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { ORGANIZATION_ROLES } from '~/server/services/organization-membership-rules'
import { updateOrganizationMemberRole } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const updateRoleSchema = z.object({ role: z.enum(ORGANIZATION_ROLES) })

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
  const body = await validateBody(event, updateRoleSchema)

  return createSuccessResponse(
    await updateOrganizationMemberRole({ organizationId: org.id, actorId: session.user.id, memberId, role: body.role })
  )
})
