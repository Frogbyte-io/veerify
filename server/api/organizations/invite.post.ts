/**
 * @openapi
 * /api/organizations/invite:
 *   post:
 *     tags: [Organizations]
 *     summary: Invite member to organization
 *     description: >
 *       Invites an email address to an organization by id. Same rules and behaviour as `POST /api/orgs/{slug}/invitations` (prefer that route), but the response is the bare invitation record instead of `{ success, data }`. Owners and admins only; only owners can invite an `owner`. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       A person who is already a member of any workspace, or who already has an unexpired pending invitation (unless `resend` is true), is rejected with 409 and a machine-readable `data.code`. An expired pending invitation does not block: a new invitation is created and the expired one is canceled.
 *     operationId: inviteOrganizationMember
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, organizationId]
 *             properties:
 *               email: { type: string, format: email }
 *               organizationId: { type: string }
 *               role: { type: string, enum: [member, admin, owner], default: member }
 *               resend: { type: boolean, description: "Resend an existing pending invitation instead of failing with 409" }
 *     responses:
 *       200: { description: "The invitation record: { id, organizationId, email, role, status, expiresAt, inviterId, createdAt, updatedAt, emailSent }" }
 *       400: { description: "email and organizationId are required" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "The caller may not invite to this organization, or not with this role" }
 *       404: { description: "Organization not found" }
 *       429: { description: "Rate limit exceeded" }
 *       409: { description: "INVITATION_ALREADY_EXISTS, ALREADY_MEMBER, EMAIL_ALREADY_IN_ORG, MEMBERSHIP_LIMIT_REACHED or INVITATION_LIMIT_REACHED (see data.code)" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { ORGANIZATION_ROLES } from '~/server/services/organization-membership-rules'
import { inviteOrganizationMember } from '~/server/services/organization-membership'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { validateBody } from '~/server/utils/validation'

const inviteSchema = z.object({
  email: z.string().trim().email('Invalid email format'),
  organizationId: z.string().min(1, 'organizationId is required'),
  role: z.enum(ORGANIZATION_ROLES).default('member'),
  resend: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const body = await validateBody(event, inviteSchema)

  return inviteOrganizationMember({
    organizationId: body.organizationId,
    actor: { id: session.user.id, name: session.user.name, email: session.user.email },
    email: body.email,
    role: body.role,
    resend: body.resend,
  })
})
