/**
 * @openapi
 * /api/orgs/{slug}/agent-webhook:
 *   delete:
 *     tags: [Organizations]
 *     summary: Remove the agent handoff webhook
 *     description: "Tasks can no longer be handed to an agent until a webhook is set again. Owners and admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: deleteAgentWebhook
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     responses:
 *       200: { description: "Removed" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace or webhook not found" }
 *       429: { description: "Rate limit exceeded" }
 */
import { deleteAgentWebhook } from '~/server/services/agent-handoff'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { rateLimits, requireRateLimit } from '~/server/utils/rate-limit'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  await requireRateLimit(event, rateLimits.standard)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  if (!(await deleteAgentWebhook(org.id))) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No agent webhook is set up'),
    })
  }
  return createSuccessResponse({ deleted: true })
})
