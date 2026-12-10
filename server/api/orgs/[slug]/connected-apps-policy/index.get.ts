/**
 * @openapi
 * /api/orgs/{slug}/connected-apps-policy:
 *   get:
 *     tags: [Organizations]
 *     summary: Get what connected apps may do
 *     description: "Whether connected apps (OAuth connections such as ChatGPT dots) may send Inbox replies: the workspace default and each project's override (null = follows the workspace). Owners and admins. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`)."
 *     operationId: getConnectedAppsPolicy
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - { name: slug, in: path, required: true, description: "Workspace slug", schema: { type: string } }
 *     responses:
 *       200: { description: "data: { allowInboxSend, projects: [{ id, name, allowInboxSend }] }" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Not an owner or admin" }
 *       404: { description: "Workspace not found" }
 */
import { getAppPolicy } from '~/server/services/oauth/app-policy'
import { requireAuth } from '~/server/utils/auth-middleware'
import { requireOrganizationRoleBySlug } from '~/server/utils/organization-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const { org } = await requireOrganizationRoleBySlug(session, getRouterParam(event, 'slug') ?? '', ['owner', 'admin'])
  return createSuccessResponse(await getAppPolicy(org.id))
})
