/**
 * @openapi
 * /api/user/github-move:
 *   post:
 *     tags: [User]
 *     summary: Ask to move a GitHub sign-in to this account
 *     description: >
 *       Starts moving a GitHub account that signs in to another Veerify user to the caller. Nothing moves yet: the
 *       caller then connects GitHub (better-auth `link-social`) within 10 minutes, in the same browser session, and the
 *       GitHub callback moves the account if it belongs to another user. The other user is told by email. Browser
 *       session only (403 for personal API keys).
 *     operationId: startGithubMove
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200: { description: "Move requested; `data.expiresAt` is when the request lapses" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API key, or a cross-site request" }
 *       409: { description: "This account already has a GitHub account connected" }
 *       503: { description: "GitHub sign-in is not set up on this server" }
 */
import { and, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { account } from '~/server/database/schema/auth'
import { startGithubMove } from '~/server/services/auth/github-move'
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

  const { expiresAt } = await startGithubMove({ userId: session.user.id, sessionId: session.session.id })
  return createSuccessResponse({ expiresAt: expiresAt.toISOString() })
})
