/**
 * @openapi
 * /api/github/app/authorize:
 *   get:
 *     tags: [GitHub]
 *     summary: GitHub App install check (OAuth callback)
 *     description: >
 *       GitHub's OAuth callback for the install flow. Links the pending installation to the workspace only when the
 *       `state` matches the flow's cookie and signed-in user, the user is still a workspace owner or admin, GitHub
 *       lists the installation among the user's, and it belongs to this App. The OAuth token is only used for that
 *       check and then revoked. Ends at `/workspace?tab=github&github=<outcome>` (connected, cancelled, requested,
 *       denied, taken, expired, failed). Not an API for clients.
 *     operationId: githubAppAuthorize
 *     parameters:
 *       - in: query
 *         name: code
 *         schema: { type: string }
 *       - in: query
 *         name: state
 *         schema: { type: string }
 *       - in: query
 *         name: error
 *         schema: { type: string }
 *     responses:
 *       302: { description: Back to Workspace settings with the outcome }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { clearInstallCookie, readInstallCookie } from '~/server/services/github/install-cookie'
import { AUTHORIZE_PATH, completeInstall, installResultPath } from '~/server/services/github/installations'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getPublicBaseUrl } from '~/server/utils/device-http'

export default defineEventHandler(async (event) => {
  const config = requireGithubApp()
  const state = readInstallCookie(event)
  clearInstallCookie(event)
  const session = await optionalAuth(event).catch(() => null)
  const userId = session && !session.credential ? session.user.id : null
  const outcome = await completeInstall(
    config,
    state,
    userId,
    getQuery(event),
    `${getPublicBaseUrl()}${AUTHORIZE_PATH}`
  )
  return sendRedirect(event, installResultPath(outcome), 302)
})
