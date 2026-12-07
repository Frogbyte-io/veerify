/**
 * @openapi
 * /api/github/app/pending:
 *   get:
 *     tags: [GitHub]
 *     summary: The GitHub installation waiting for confirmation
 *     description: >
 *       For Veerify's confirmation page: the GitHub account (as GitHub reports it to the App) and the workspace of an
 *       install that came back from GitHub without the flow's `state`. Needs the install flow's cookie and the same
 *       signed-in user (browser session). 404 when nothing waits for confirmation. Not an API for clients.
 *     operationId: githubAppPendingInstall
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "installationId, accountLogin, accountType, workspaceName" }
 *       401: { description: Not authenticated }
 *       403: { description: Personal API keys }
 *       404: { description: Nothing waits for confirmation }
 *       503: { description: GitHub is not set up on this server }
 */
import { requireGithubApp } from '~/server/services/github/config'
import { readInstallCookie } from '~/server/services/github/install-cookie'
import { describePendingInstall } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  const config = requireGithubApp()
  const pending = await describePendingInstall(config, readInstallCookie(event), session.user.id)
  if (!pending) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No GitHub installation is waiting for confirmation'),
    })
  }
  return createSuccessResponse(pending)
})
