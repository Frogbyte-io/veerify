/**
 * @openapi
 * /api/orgs/{slug}/agent-webhook/test:
 *   post:
 *     tags: [Organizations]
 *     summary: Send a test event to the agent handoff webhook
 *     description: "Posts a signed { type: 'ping' } event. data.ok tells whether the webhook answered 2xx. Owners and admins; 5 per minute. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: testAgentWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     responses:
 *       200: { description: "data: { ok, status, error }" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace or webhook not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { testAgentWebhook } from '~/server/services/agent-handoff'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  await requireRateLimit(event, {
    maxRequests: 5,
    windowSeconds: 60,
    identifier: 'agent-webhook-test',
    subject: org.id,
  })
  return createSuccessResponse(await testAgentWebhook(org.id))
})
