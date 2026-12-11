/**
 * @openapi
 * /api/user/password:
 *   post:
 *     tags: [User]
 *     summary: Set a first password
 *     description: >
 *       For someone who signs in only with GitHub: adds a password login (email + this password), so GitHub can then be
 *       disconnected. Only when the account has no password yet; changing one goes through better-auth
 *       `change-password`. Needs a sign-in from the last 24 hours and a browser session (403 for
 *       personal API keys). The account's email is told.
 *     operationId: setFirstPassword
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [password]
 *             properties:
 *               password: { type: string, minLength: 8, maxLength: 128 }
 *     responses:
 *       200: { description: "Password set" }
 *       400: { description: "Password too short or too long" }
 *       401: { description: "Not authenticated" }
 *       403: { description: "Personal API key, cross-site request, or the sign-in is too old (`SESSION_NOT_FRESH`): sign in again" }
 *       409: { description: "The account already has a password" }
 */
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { auth } from '~/lib/auth'
import { db } from '~/server/database/drizzle'
import { session as sessionTable } from '~/server/database/schema/auth'
import { sendPasswordAddedEmail } from '~/lib/email'
import { requireInteractiveSession } from '~/server/utils/auth-middleware'
import { requireSameOrigin } from '~/server/utils/device-http'
import { createLogger } from '~/server/utils/logger'
import { createErrorResponse, createSuccessResponse, ErrorCode } from '~/server/utils/response'
import { validateBody } from '~/server/utils/validation'

const logger = createLogger('user-password')

const bodySchema = z.object({ password: z.string().min(8).max(128) })

/**
 * How recent the sign-in must be. Measured from the session's creation (the sign-in itself): better-auth's own
 * `setPassword` does not check freshness, and `session.updatedAt` moves forward whenever a session is refreshed. A
 * stolen, older session cookie therefore cannot add a password and keep access after the session ends.
 */
const SET_PASSWORD_MAX_SIGN_IN_AGE_MS = 24 * 60 * 60_000

function notFresh() {
  return createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    data: createErrorResponse(ErrorCode.FORBIDDEN, 'Sign in again to set a password', { code: 'SESSION_NOT_FRESH' }),
  })
}

export default defineEventHandler(async (event) => {
  requireSameOrigin(event)
  const session = await requireInteractiveSession(event)
  const { password } = await validateBody(event, bodySchema)

  const [row] = await db
    .select({ createdAt: sessionTable.createdAt })
    .from(sessionTable)
    .where(eq(sessionTable.id, session.session.id))
  if (!row || Date.now() - row.createdAt.getTime() >= SET_PASSWORD_MAX_SIGN_IN_AGE_MS) throw notFresh()

  try {
    // better-auth refuses when a password exists.
    await auth.api.setPassword({ body: { newPassword: password }, headers: event.headers })
  } catch (error) {
    const code = (error as { body?: { code?: string } })?.body?.code
    if (code === 'PASSWORD_ALREADY_SET') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        data: createErrorResponse(ErrorCode.CONFLICT, 'This account already has a password', { code }),
      })
    }
    if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        data: createErrorResponse(ErrorCode.VALIDATION_ERROR, 'Use 8 to 128 characters', { code }),
      })
    }
    throw error
  }

  const base = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
  void sendPasswordAddedEmail({
    to: session.user.email,
    name: session.user.name || session.user.email.split('@')[0],
    email: session.user.email,
    addedAt: new Date(),
    resetUrl: `${base}/forgot-password`,
  }).catch((error) => {
    logger.warn('Could not send the password added email', {
      userId: session.user.id,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  })

  return createSuccessResponse({ passwordSet: true })
})
