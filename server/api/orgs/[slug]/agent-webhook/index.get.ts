/**
 * @openapi
 * /api/orgs/{slug}/agent-webhook:
 *   get:
 *     tags: [Organizations]
 *     summary: Get the agent handoff webhook
 *     description: "The workspace's agent handoff webhook (where hand_off_to_agent sends tasks), or null. The URL and secret are never returned, only urlHint. Owners and admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: getAgentWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     responses:
 *       200: { description: "data: the webhook or null" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace not found" }
 */
import { getAgentWebhook, toAgentWebhookDto } from '~/server/services/agent-handoff'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  const row = await getAgentWebhook(org.id)
  return createSuccessResponse(row ? toAgentWebhookDto(row) : null)
})
