/**
 * @openapi
 * /api/github/app/pending:
 *   get:
 *     tags: [GitHub]
 *     summary: The GitHub installation waiting for confirmation
 *     description: >
 *       For Veerify's confirmation page of an install that came back from GitHub without the flow's `state`:
 *       `step: start` with only the target workspace before GitHub has verified the user, `step: final` with the
 *       verified GitHub account after. Never returns account details for an unverified candidate. Needs the install flow's cookie and the same
 *       signed-in user (browser session). 404 when nothing waits for confirmation. Not an API for clients.
 *     operationId: githubAppPendingInstall
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "step (start | final), flowId, workspaceName, account ({ login, type }, final only)" }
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
  requireGithubApp()
  const pending = await describePendingInstall(readInstallCookie(event), session.user.id)
  if (!pending) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'No GitHub installation is waiting for confirmation'),
    })
  }
  return createSuccessResponse(pending)
})
