/**
 * The one-time code that hands a browser sign-in to the Android app (`docs/plans/2026-12-25-android-app.md`,
 * stage 2). The browser asks for a code bound to the app's PKCE challenge (`POST /api/user/app-sign-in`); the app
 * exchanges it, with the verifier, for a session of its own (`native-app-plugin.ts`). Only the code's hash is stored.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, like, lt } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { session, verification } from '~/server/database/schema/auth'

export const APP_SIGN_IN_CODE_TTL_MS = 2 * 60_000
export const APP_SIGN_IN_PREFIX = 'native-app-sign-in:'

interface Handoff {
  userId: string
  sessionId: string
  challenge: string
}

const sha256 = (value: string, encoding: 'hex' | 'base64url') => createHash('sha256').update(value).digest(encoding)

const identifierOf = (code: string) => APP_SIGN_IN_PREFIX + sha256(code, 'hex')

export async function createAppSignInCode(input: Handoff, now = new Date()): Promise<{ code: string }> {
  // Codes that were never used.
  await db
    .delete(verification)
    .where(and(like(verification.identifier, `${APP_SIGN_IN_PREFIX}%`), lt(verification.expiresAt, now)))
  const code = randomBytes(32).toString('base64url')
  await db.insert(verification).values({
    id: randomUUID(),
    identifier: identifierOf(code),
    value: JSON.stringify({ userId: input.userId, sessionId: input.sessionId, challenge: input.challenge }),
    expiresAt: new Date(now.getTime() + APP_SIGN_IN_CODE_TTL_MS),
    createdAt: now,
    updatedAt: now,
  })
  return { code }
}

/**
 * Uses the code up, whatever happens next, so a wrong verifier gets no second try. Returns whom to sign in and when
 * the browser signed in, or null if the code, the verifier or the browser's session is no good.
 */
export async function consumeAppSignInCode(
  input: { code: string; verifier: string },
  now = new Date()
): Promise<{ userId: string; signedInAt: Date } | null> {
  const [row] = await db
    .delete(verification)
    .where(eq(verification.identifier, identifierOf(input.code)))
    .returning({ value: verification.value, expiresAt: verification.expiresAt })
  if (!row || row.expiresAt <= now) return null

  const handoff = JSON.parse(row.value) as Handoff
  const expected = Buffer.from(handoff.challenge)
  const actual = Buffer.from(sha256(input.verifier, 'base64url'))
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null

  // Signed out in the browser since: the handoff is off.
  const [browser] = await db
    .select({ createdAt: session.createdAt })
    .from(session)
    .where(and(eq(session.id, handoff.sessionId), eq(session.userId, handoff.userId), gt(session.expiresAt, now)))
  return browser ? { userId: handoff.userId, signedInAt: browser.createdAt } : null
}
