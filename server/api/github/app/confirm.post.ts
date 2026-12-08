/**
 * @openapi
 * /api/github/app/confirm:
 *   post:
 *     tags: [GitHub]
 *     summary: Confirm the GitHub installation waiting for confirmation
 *     description: >
 *       A step on Veerify's confirmation page of an install that came back from GitHub without the flow's `state`.
 *       First step: returns GitHub's OAuth page, where GitHub verifies the user administers the installation's
 *       account (nothing is linked there). Final step, after that verification: links the verified account and
 *       returns the Workspace settings page with the outcome. Same-origin requests with the install flow's cookie and the same
 *       signed-in user (browser session) only. Not an API for clients.
 *     operationId: githubAppConfirmInstall
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [flowId]
 *             properties:
 *               flowId: { type: string, description: The flowId from GET /api/github/app/pending that the page shows }
 *     responses:
 *       200: { description: "{ url }: GitHub's OAuth page, or Workspace settings with the outcome" }
 *       401: { description: Not authenticated }
 *       403: { description: "Personal API keys, or a cross-site request" }
 *       400: { description: Missing flowId }
 *       404: { description: Nothing waits for confirmation }
 *       409: { description: "The page showed another candidate or step (a stale tab); the current flow is left as it is" }
 *       503: { description: GitHub is not set up on this server }
 */
import { z } from 'zod'
import { requireGithubApp } from '~/server/services/github/config'
import { clearInstallCookie, readInstallCookie, writeInstallCookie } from '~/server/services/github/install-cookie'
import { AUTHORIZE_PATH, confirmInstallStep, installResultPath } from '~/server/services/github/installations'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { getPublicBaseUrl, requireSameOrigin } from '~/server/utils/device-http'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const bodySchema = z.object({ flowId: z.string().min(1).max(200) })

export default defineEventHandler(async (event) => {
  const session = await requireInteractiveSession(event)
  requireSameOrigin(event)
  const config = requireGithubApp()
  // The candidate the page showed; a candidate another tab swapped in since has another flow id.
  const { flowId } = await validateBody(event, bodySchema)
  const step = await confirmInstallStep(
    config,
    readInstallCookie(event),
    session.user.id,
    flowId,
    `${getPublicBaseUrl()}${AUTHORIZE_PATH}`
  )

  switch (step.kind) {
    case 'oauth':
      writeInstallCookie(event, step.state)
      return createSuccessResponse({ url: step.url })
    case 'done':
      clearInstallCookie(event)
      return createSuccessResponse({ url: installResultPath(step.outcome) })
    case 'stale':
      // Leaves the cookie alone: a newer flow in another tab carries on.
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(
          ErrorCode.CONFLICT,
          'This page is out of date: connecting GitHub continued in another tab. Close this one.'
        ),
      })
    default:
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse(ErrorCode.NOT_FOUND, 'No GitHub installation is waiting for confirmation'),
      })
  }
})
