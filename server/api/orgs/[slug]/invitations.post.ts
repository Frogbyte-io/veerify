/**
 * @openapi
 * /api/orgs/{slug}/invitations:
 *   post:
 *     tags: [Organizations]
 *     summary: Invite a member to the workspace
 *     description: >
 *       Invites an email address to the organization (workspace) and emails them an invitation link that is valid for 48 hours. Owners and admins only; only owners can invite someone as `owner`. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       A person can belong to one workspace: an existing member of this or any other workspace is rejected with 409. An unexpired pending invitation for the same address is rejected with 409 unless `resend` is true, which extends it and sends the email again (keeping its role). Expired pending invitations do not block and are canceled when the new one is created.
 *       The workspace allows at most 50 members and 100 pending invitations. `data.emailSent` is false when the invitation was created but the email could not be sent; resend it later.
 *     operationId: createOrganizationInvitation
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: path
 *         name: slug
 *         required: true
 *         description: "Organization (workspace) slug"
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *               role: { type: string, enum: [member, admin, owner], default: member }
 *               resend: { type: boolean, default: false, description: "Resend an existing pending invitation instead of failing with 409" }
 *     responses:
 *       201: { description: "{ id, organizationId, email, role, status, expiresAt, inviterId, createdAt, updatedAt, emailSent }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not an owner or admin, or an admin tried to invite an owner" }
 *       404: { description: "Organization not found" }
 *       409: { description: "INVITATION_ALREADY_EXISTS, ALREADY_MEMBER, EMAIL_ALREADY_IN_ORG, MEMBERSHIP_LIMIT_REACHED or INVITATION_LIMIT_REACHED (see data.code)" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { ORGANIZATION_ROLES } from '~/server/services/organization-membership-rules'
import { inviteOrganizationMember } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const inviteSchema = z.object({
  email: z.string().trim().email('Invalid email format'),
  role: z.enum(ORGANIZATION_ROLES).default('member'),
  resend: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const body = await validateBody(event, inviteSchema)

  const result = await inviteOrganizationMember({
    organizationId: org.id,
    actor: { id: session.user.id, name: session.user.name, email: session.user.email },
    email: body.email,
    role: body.role,
    resend: body.resend,
  })

  setResponseStatus(event, 201)
  return createSuccessResponse(result)
})
