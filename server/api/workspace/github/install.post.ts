/**
 * @openapi
 * /api/workspace/github/install:
 *   post:
 *     tags: [GitHub]
 *     summary: Start installing the GitHub App
 *     description: >
 *       Starts connecting a GitHub account or organization to the active workspace: returns the GitHub page that
 *       installs the Veerify GitHub App and sets a short-lived cookie for the rest of the flow (GitHub's Setup URL
 *       and an OAuth check that the signed-in user can access the installation). Open `url` in the same browser.
 *       Workspace owners and admins only, signed in with a browser session (403 for personal API keys).
 *     operationId: startWorkspaceGithubInstall
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "{ url }: the GitHub install page" }
 *       401: { description: Not authenticated }
 *       403: { description: Not a workspace owner or admin, an API key, or a cross-site request }
 *       503: { description: GitHub is not set up on this server }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { writeInstallCookie } from '~/server/services/github/install-cookie'
import { newInstallState } from '~/server/services/github/install-state'
import { installPageUrl } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { requireOrganizationAdmin } from '~/server/utils/project-access'
import { requireAuthWithOrganization } from '~/server/utils/project-context'
import { createSuccessResponse } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  await requireInteractiveSession(event)
  requireSameOrigin(event)
  const { session, organizationId } = await requireAuthWithOrganization(event)
  await requireOrganizationAdmin(organizationId, session.user.id)
  const config = requireGithubApp()
  const state = newInstallState({ userId: session.user.id, organizationId })
  writeInstallCookie(event, state)
  return createSuccessResponse({ url: installPageUrl(config, state.nonce) })
})
