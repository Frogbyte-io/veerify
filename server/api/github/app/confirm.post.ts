/**
 * @openapi
 * /api/github/app/confirm:
 *   post:
 *     tags: [GitHub]
 *     summary: Confirm the GitHub installation waiting for confirmation
 *     description: >
 *       The user confirmed, on Veerify's confirmation page, the GitHub account of an install that came back from
 *       GitHub without the flow's `state`. Returns GitHub's OAuth page, where GitHub confirms the user administers
 *       that account; only then is it linked. Same-origin requests with the install flow's cookie and the same
 *       signed-in user (browser session) only. Not an API for clients.
 *     operationId: githubAppConfirmInstall
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "{ url }: GitHub's OAuth page" }
 *       401: { description: Not authenticated }
 *       403: { description: Personal API keys, or a cross-site request }
 *       404: { description: Nothing waits for confirmation }
 *       503: { description: GitHub is not set up on this server }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { readInstallCookie, writeInstallCookie } from '~/server/services/github/install-cookie'
import { AUTHORIZE_PATH, confirmPendingInstall, oauthAuthorizeUrl } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { getPublicBaseUrl, requireSameOrigin } from '~/server/utils/device-http'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  requireSameOrigin(event)
  const config = requireGithubApp()
  const state = confirmPendingInstall(readInstallCookie(event), session.user.id)
  if (!state) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No GitHub installation is waiting for confirmation'),
    })
  }
  writeInstallCookie(event, state)
  return createSuccessResponse({
    url: oauthAuthorizeUrl(config, state.nonce, `${getPublicBaseUrl()}${AUTHORIZE_PATH}`),
  })
})
