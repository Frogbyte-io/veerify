/**
 * @openapi
 * /api/github/app/setup:
 *   get:
 *     tags: [GitHub]
 *     summary: GitHub App Setup URL
 *     description: >
 *       GitHub sends the browser here after the Veerify GitHub App is installed or its settings are saved. Continues
 *       the install started from Workspace settings (it needs that flow's cookie and the same signed-in user): the
 *       installation id is kept only as a candidate and the browser goes on to GitHub's OAuth page, so GitHub can
 *       confirm the user may access the installation. Otherwise ends at `/workspace?tab=github&github=<outcome>`. Not an
 *       API for clients.
 *     operationId: githubAppSetup
 *     parameters:
 *       - in: query
 *         name: installation_id
 *         schema: { type: string }
 *       - in: query
 *         name: setup_action
 *         schema: { type: string, enum: [install, update, request] }
 *       - in: query
 *         name: state
 *         schema: { type: string }
 *     responses:
 *       302: { description: To GitHub's OAuth page, or back to Tasks settings with the outcome }
 */
import { readGithubAppConfig } from '~/server/services/github/config'
import { clearInstallCookie, readInstallCookie, writeInstallCookie } from '~/server/services/github/install-cookie'
import {
  acceptSetup,
  AUTHORIZE_PATH,
  installResultPath,
  oauthAuthorizeUrl,
} from '~/server/services/github/installations'
import { optionalAuth } from '~/server/utils/auth-middleware'
import { getPublicBaseUrl } from '~/server/utils/device-http'

export default defineEventHandler(async (event) => {
  const config = readGithubAppConfig()
  if (!config) {
    clearInstallCookie(event)
    return sendRedirect(event, installResultPath('failed'), 302)
  }
  const session = await optionalAuth(event).catch(() => null)
  const userId = session && !session.credential ? session.user.id : null
  const result = acceptSetup(readInstallCookie(event), userId, getQuery(event))
  if (result.kind === 'done') {
    clearInstallCookie(event)
    return sendRedirect(event, installResultPath(result.outcome), 302)
  }
  writeInstallCookie(event, result.state)
  return sendRedirect(
    event,
    oauthAuthorizeUrl(config, result.state.nonce, `${getPublicBaseUrl()}${AUTHORIZE_PATH}`),
    302
  )
})
