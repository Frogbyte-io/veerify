/**
 * better-auth endpoint `POST /api/auth/native-app/sign-in`: the Android app trades the one-time code and its PKCE
 * verifier for a session of its own (`native-app-sign-in.ts`). It is a better-auth endpoint so the session, its
 * cookies and every hook are those of any other sign-in.
 */

import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, formCsrfMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'
import { BASE64URL_256_BITS } from '~/lib/android-app'
import { consumeAppSignInCode } from './native-app-sign-in'

const PATH = '/native-app/sign-in'
const MAX_VERIFIER_LENGTH = 128

/** One answer for every failure: a caller learns nothing about which part was wrong. */
function refused() {
  return new APIError('UNAUTHORIZED', {
    code: 'APP_SIGN_IN_FAILED',
    message: 'This sign-in could not be completed. Start again from the app.',
  })
}

export function nativeAppSignIn() {
  return {
    id: 'native-app-sign-in',
    endpoints: {
      signInNativeApp: createAuthEndpoint(
        PATH,
        {
          method: 'POST',
          // Loose on purpose: a schema error would answer differently from `refused()`.
          body: z.object({ code: z.unknown(), verifier: z.unknown() }),
          requireHeaders: true,
          // Refuses cross-site requests even without cookies, so no page can sign a browser in to another account.
          use: [formCsrfMiddleware],
        },
        async (ctx) => {
          const { code, verifier } = ctx.body
          if (typeof code !== 'string' || !BASE64URL_256_BITS.test(code)) throw refused()
          const handoff = await consumeAppSignInCode({
            code,
            verifier: typeof verifier === 'string' && verifier.length <= MAX_VERIFIER_LENGTH ? verifier : '',
          })
          if (!handoff) throw refused()
          const user = await ctx.context.internalAdapter.findUserById(handoff.userId)
          if (!user) throw refused()
          // `overrideAll` (the fourth argument) is what lets `createdAt` replace "now": the app's session is as old
          // as the browser sign-in it came from, so it never counts as a fresh one (POST /api/user/password).
          const session = await ctx.context.internalAdapter.createSession(
            user.id,
            false,
            { createdAt: handoff.signedInAt },
            true
          )
          if (!session) throw refused()
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ status: true })
        }
      ),
    },
    rateLimit: [{ pathMatcher: (path: string) => path === PATH, window: 60, max: 10 }],
  } satisfies BetterAuthPlugin
}
