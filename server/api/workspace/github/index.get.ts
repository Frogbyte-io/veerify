/**
 * @openapi
 * /api/workspace/github:
 *   get:
 *     tags: [GitHub]
 *     summary: Get the workspace's GitHub installations
 *     description: >
 *       Whether the GitHub App is set up on this server, and the GitHub App installations linked to the active
 *       workspace (account, type, repository selection, suspended, a link to the installation's settings on GitHub).
 *       `canManage` is true when signed in with a browser session (connecting and disconnecting need one). Workspace
 *       owners and admins only. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getWorkspaceGithub
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "configured, appSlug, canManage, installations[]" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin }
 */
import { readGithubAppConfig } from '~/server/services/github/config'
import { listInstallations } from '~/server/services/github/installations'
import { isCredentialPrincipal } from '~/server/utils/auth-middleware'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const { session, organizationId } = await requireAuthWithOrganization(event)
  await requireOrganizationAdmin(organizationId, session.user.id)
  const config = readGithubAppConfig()
  return createSuccessResponse({
    configured: Boolean(config),
    appSlug: config?.slug ?? null,
    canManage: !isCredentialPrincipal(session),
    installations: await listInstallations(organizationId, config),
  })
})
