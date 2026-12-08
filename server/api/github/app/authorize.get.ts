/**
 * @openapi
 * /api/github/app/authorize:
 *   get:
 *     tags: [GitHub]
 *     summary: GitHub App install check (OAuth callback)
 *     description: >
 *       GitHub's OAuth callback for the install flow. Links the pending installation to the workspace only when the
 *       `state` matches the flow's cookie and signed-in user, the user is still a workspace owner or admin, GitHub
 *       lists the installation among the user's, it belongs to this App, and the user administers its GitHub account
 *       (is that personal account, or an active admin of that organization). The OAuth token is only used for that
 *       check, then revoked (best effort), and never stored. A candidate that came back to the Setup URL without the flow's `state` is only
 *       verified here and goes back to the confirmation page for a final confirmation. Otherwise ends at `/workspace?tab=github&github=<outcome>` (connected, cancelled, removed,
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
 *       302: { description: "Back to Workspace settings with the outcome, or to the confirmation page" }
 *       503: { description: GitHub is not set up on this server (`GITHUB_NOT_CONFIGURED`) }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { clearInstallCookie, readInstallCookie, writeInstallCookie } from '~/server/services/github/install-cookie'
import {
  AUTHORIZE_PATH,
  completeInstall,
  CONFIRM_PAGE_PATH,
  installResultPath,
} from '~/server/services/github/installations'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getPublicBaseUrl } from '~/server/utils/device-http'

export default defineEventHandler(async (event) => {
  const config = requireGithubApp()
  const state = readInstallCookie(event)
  const session = await optionalAuth(event).catch(() => null)
  const userId = session && !session.credential ? session.user.id : null
  const outcome = await completeInstall(
    config,
    state,
    userId,
    getQuery(event),
    `${getPublicBaseUrl()}${AUTHORIZE_PATH}`
  )
  if (typeof outcome === 'object') {
    // Verified for a candidate that came without our state: the user confirms the account before it is linked.
    writeInstallCookie(event, outcome.verified)
    return sendRedirect(event, CONFIRM_PAGE_PATH, 302)
  }
  clearInstallCookie(event)
  return sendRedirect(event, installResultPath(outcome), 302)
})
