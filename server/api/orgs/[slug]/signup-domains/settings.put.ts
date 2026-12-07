/**
 * @openapi
 * /api/orgs/{slug}/signup-domains/settings:
 *   put:
 *     tags: [Organizations]
 *     summary: Update signup domain settings
 *     description: >
 *       Sets whether the workspace's owners and admins get an in-app notification when someone joins through a signup domain (default true). Owners and admins only. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateOrganizationSignupDomainSettings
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
 *             required: [notifyAdmins]
 *             properties:
 *               notifyAdmins: { type: boolean }
 *     responses:
 *       200: { description: "{ notifyAdmins }" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Caller is not an owner or admin" }
 *       404: { description: "Organization not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { z } from 'zod'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationFromSlugParam } from '~/server/utils/organization-access'
import { setSignupDomainNotifyAdmins } from '~/server/services/organization-signup-domains'
import { requireRateLimit, rateLimits } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const settingsSchema = z.object({ notifyAdmins: z.boolean() })

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const org = await requireOrganizationFromSlugParam(event)
  const body = await validateBody(event, settingsSchema)

  return createSuccessResponse(
    await setSignupDomainNotifyAdmins({
      organizationId: org.id,
      actorId: session.user.id,
      notifyAdmins: body.notifyAdmins,
    })
  )
})
