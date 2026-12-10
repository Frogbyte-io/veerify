/**
 * @openapi
 * /api/orgs/{slug}/agent-webhook:
 *   put:
 *     tags: [Organizations]
 *     summary: Create or update the agent handoff webhook
 *     description: "Sets where hand_off_to_agent sends tasks (one webhook per workspace), e.g. a T3 Code webhook-triggered task URL. Deliveries are signed: X-Veerify-Signature = sha256=HMAC-SHA256(secret, '<X-Veerify-Timestamp>.<body>'). Creating the webhook, or rotateSecret, returns the signing secret once in data.secret. https only unless AGENT_WEBHOOK_ALLOW_PRIVATE=true. Owners and admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: saveAgentWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, maxLength: 60, description: "Shown in task activity, e.g. T3 Code" }
 *               url: { type: string, maxLength: 2000, description: "Required when creating" }
 *               enabled: { type: boolean }
 *               rotateSecret: { type: boolean, description: "Issue a new signing secret (returned once)" }
 *     responses:
 *       200: { description: "data.webhook, and data.secret when a secret was issued" }
 *       400: { description: "Invalid URL, or no URL when creating" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace not found" }
 *       503: { description: "SECRETS_ENCRYPTION_KEY is not set" }
 */
import { z } from 'zod'
import { saveAgentWebhook } from '~/server/services/agent-handoff'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { rateLimits, requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({
  name: z.string().max(60).optional(),
  url: z.string().trim().min(1).max(2000).optional(),
  enabled: z.boolean().optional(),
  rotateSecret: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  const body = await validateBody(event, bodySchema)
  return createSuccessResponse(await saveAgentWebhook(org.id, session.user.id, body))
})
