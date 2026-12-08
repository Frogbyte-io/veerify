/**
 * @openapi
 * /api/workspace/github:
 *   get:
 *     tags: [GitHub]
 *     summary: Get the workspace's GitHub installations
 *     description: >
 *       The GitHub App installations linked to the workspace `organizationId` (the one the page shows, never the
 *       session's active workspace) (account, type, repository selection, suspended, a link to the installation's settings on GitHub).
 *       `canManage` is true when signed in with a browser session (connecting and disconnecting need one). Workspace
 *       owners and admins only. Requires authentication: a session cookie or a personal API key
 *       (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getWorkspaceGithub
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     parameters:
 *       - in: query
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: "appSlug, canManage, installations[]" }
 *       400: { description: Missing organizationId }
 *       401: { description: Not authenticated }
 *       403: { description: Not an owner or admin of that workspace }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { listInstallations } from '~/server/services/github/installations'
import { requireGithubWorkspace } from '~/server/services/github/workspace-access'
import { isCredentialPrincipal, requireAuth } from '~/server/utils/auth-middleware'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const organizationId = await requireGithubWorkspace(event, session)
  const config = requireGithubApp()
  return createSuccessResponse({
    appSlug: config.slug,
    canManage: !isCredentialPrincipal(session),
    installations: await listInstallations(organizationId, config),
  })
})
