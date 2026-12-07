/**
 * @openapi
 * /api/workspace/github/installations/{installationId}:
 *   delete:
 *     tags: [GitHub]
 *     summary: Disconnect a GitHub installation
 *     description: >
 *       Removes a GitHub App installation from the workspace `organizationId` (the one the page shows, never the
 *       session's active workspace); an installation of another workspace is 404. The App stays installed on GitHub; uninstall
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
 *       - in: query
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Disconnected }
 *       400: { description: Missing organizationId }
 *       401: { description: Not authenticated }
 *       403: { description: "Not an owner or admin of that workspace, an API key, or a cross-site request" }
 *       404: { description: Installation not found in this workspace }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { unlinkInstallation } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { requireGithubWorkspace } from '~/server/services/github/workspace-access'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  requireSameOrigin(event)
  const organizationId = await requireGithubWorkspace(event, session)
  requireGithubApp()
  await unlinkInstallation(organizationId, getRouterParam(event, 'installationId') ?? '')
  return createSuccessResponse({ disconnected: true })
})
