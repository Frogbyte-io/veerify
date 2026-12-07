/**
 * @openapi
 * /api/orgs/{slug}/signup-domains:
 *   post:
 *     tags: [Organizations]
 *     summary: Claim a signup domain
 *     description: >
 *       Claims a mail domain for the workspace so people who sign up with a verified address on it can join as members. Owners and admins only, and only for the domain of the caller's own verified email address (with a personal API key, the key owner's). Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *       The domain is normalised (trimmed, lower-cased, punycode) and matched exactly, without subdomains. Public mail domains such as gmail.com cannot be claimed. A domain belongs to at most one workspace, and a workspace can claim at most 10.
 *     operationId: createOrganizationSignupDomain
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
 *             required: [domain]
 *             properties:
 *               domain: { type: string, example: example.com }
 *     responses:
 *       201: { description: "{ id, domain, createdAt, createdBy: { id, name } | null }" }
 *       400: { description: "Validation failed, INVALID_DOMAIN or PUBLIC_EMAIL_DOMAIN (see data.code)" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "FORBIDDEN (caller is not an owner or admin) or DOMAIN_NOT_YOURS (not the domain of the caller's verified email)" }
 *       404: { description: "Organization not found" }
 *       409: { description: "DOMAIN_ALREADY_CLAIMED or SIGNUP_DOMAIN_LIMIT_REACHED (see data.code)" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { addSignupDomain } from '~/server/services/organization-signup-domains'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const addSchema = z.object({
  // Only the shape: the service normalises and validates the domain itself (400 INVALID_DOMAIN).
  domain: z.string(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const body = await validateBody(event, addSchema)

  const result = await addSignupDomain({
    organizationId: org.id,
    actor: { id: session.user.id },
    domain: body.domain,
  })

  setResponseStatus(event, 201)
  return createSuccessResponse(result)
})
