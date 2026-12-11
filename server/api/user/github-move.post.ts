/**
 * @openapi
 * /api/user/github-move:
 *   post:
 *     tags: [User]
 *     summary: Move a GitHub sign-in to this account
 *     description: >
 *       Starts Connect GitHub for the caller with a move request: when GitHub sends this browser back (within 10
 *       minutes) and the GitHub account signs in to another Veerify user, it moves to the caller and that user is told
 *       by email. Returns the GitHub URL to open. Only this OAuth round trip can move the account; a cancelled one
 *       leaves nothing behind that a later Connect GitHub could use. Browser session only (403 for personal API keys).
 *     operationId: startGithubMove
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "`data.url` is the GitHub authorization page to open in this browser" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API key, or a cross-site request" }
 *       409: { description: "This account already has a GitHub account connected" }
 *       503: { description: "GitHub sign-in is not set up on this server" }
 */
import { and, eq } from 'drizzle-orm'
import { auth } from '~/lib/auth'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'
import { GITHUB_MOVE_RETURN_PATH, startGithubMove } from '~/server/services/auth/github-move'
import { requireGithubApp } from '~/server/services/github/config'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  requireGithubApp()

  const [connected] = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, session.user.id), eq(account.providerId, 'github')))
    .limit(1)
  if (connected) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Conflict',
      data: createErrorResponse(ErrorCode.CONFLICT, 'Disconnect the GitHub account on this account first'),
    })
  }

  // better-auth's own Connect GitHub, started here so the move request is tied to its OAuth state.
  const { headers, response } = await auth.api.linkSocialAccount({
    body: {
      provider: 'github',
      // `github=moved` is added only when the account actually moved (`finishGithubMoveCallback`).
      callbackURL: GITHUB_MOVE_RETURN_PATH,
      errorCallbackURL: `${GITHUB_MOVE_RETURN_PATH}&github=link-failed`,
    },
    headers: event.headers,
    returnHeaders: true,
  })
  const state = new URL(response.url).searchParams.get('state')
  if (!state) {
    throw createError({
      statusCode: 502,
      statusMessage: 'Bad Gateway',
      data: createErrorResponse(ErrorCode.INTERNAL_ERROR, 'Could not start Connect GitHub'),
    })
  }
  await startGithubMove({ userId: session.user.id, state })
  // The OAuth state cookie better-auth set for this browser.
  for (const cookie of headers.getSetCookie()) appendResponseHeader(event, 'set-cookie', cookie)
  return createSuccessResponse({ url: response.url })
})
