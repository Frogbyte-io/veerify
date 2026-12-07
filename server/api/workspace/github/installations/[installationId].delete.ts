/**
 * @openapi
 * /api/workspace/github/installations/{installationId}:
 *   delete:
 *     tags: [GitHub]
 *     summary: Disconnect a GitHub installation
 *     description: >
 *       Removes a GitHub App installation from the active workspace. The App stays installed on GitHub; uninstall
 *       it from the installation's settings page on GitHub. `installationId` is the Veerify id from GET
 *       /api/workspace/github. Workspace owners and admins only, signed in with a browser session (403 for personal
 *       API keys).
 *     operationId: deleteWorkspaceGithubInstallation
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - in: path
 *         name: installationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Disconnected }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin, or an API key }
 *       404: { description: Installation not found in this workspace }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { unlinkInstallation } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  await requireInteractiveSession(event)
  const { session, organizationId } = await requireAuthWithOrganization(event)
  await requireOrganizationAdmin(organizationId, session.user.id)
  requireGithubApp()
  await unlinkInstallation(organizationId, getRouterParam(event, 'installationId') ?? '')
  return createSuccessResponse({ disconnected: true })
})
