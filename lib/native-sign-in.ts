/**
 * GitHub sign-in inside the native app (`docs/plans/2026-12-25-android-app.md`, stage 2): the browser signs in and
 * hands the app a one-time code, which only the holder of the verifier kept here can use.
 */

import { BASE64URL_256_BITS, isAndroidAppId, signedInUrlPrefix, type AndroidAppId } from '~/lib/android-app'
import { isAppRelativePath } from '~/lib/app-path'
import { getShellInfo, openSignInTab } from '~/lib/native-app'

export const PENDING_SIGN_IN_KEY = 'veerify:native-sign-in'
const PENDING_TTL_MS = 10 * 60_000
export const SIGN_IN_FAILED_PATH = '/login?appSignIn=failed'

interface PendingSignIn {
  verifier: string
  app: AndroidAppId
  redirect: string
  expiresAt: number
}

// Narrowly typed alias: Nitro's typed `$fetch` exceeds TypeScript's instantiation depth (TS2589).
const post = (url: string, body?: unknown) =>
  ($fetch as unknown as (url: string, options: object) => Promise<unknown>)(url, { method: 'POST', body })

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function readPending(): PendingSignIn | null {
  try {
    const pending = JSON.parse(window.localStorage.getItem(PENDING_SIGN_IN_KEY) || 'null') as PendingSignIn | null
    if (!pending || typeof pending.verifier !== 'string' || !isAndroidAppId(pending.app)) return null
    return pending.expiresAt > Date.now() ? pending : null
  } catch {
    return null
  }
}

/** Opens the browser to sign in; `redirect` is where the app goes afterwards. */
export async function startNativeSignIn(redirect: string): Promise<void> {
  const app = (await getShellInfo()).signInScheme
  if (!isAndroidAppId(app)) throw new Error('This version of the app cannot sign in with GitHub.')

  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const pending: PendingSignIn = { verifier, app, redirect, expiresAt: Date.now() + PENDING_TTL_MS }
  window.localStorage.setItem(PENDING_SIGN_IN_KEY, JSON.stringify(pending))

  const url = new URL('/app-sign-in', window.location.origin)
  url.search = new URLSearchParams({ challenge, app }).toString()
  await openSignInTab(url.toString())
}

/**
 * Handles `<app id>://signed-in?code=…`. Does nothing without a pending sign-in for that app id, so a link cannot sign
 * the app in to someone else's account.
 */
export async function finishNativeSignIn(url: string): Promise<void> {
  const pending = readPending()
  if (!pending || !url.startsWith(signedInUrlPrefix(pending.app))) return
  const code = new URLSearchParams(url.slice(signedInUrlPrefix(pending.app).length)).get('code')
  if (!code || !BASE64URL_256_BITS.test(code)) return
  // Before the first await: the same URL delivered twice must find nothing the second time.
  window.localStorage.removeItem(PENDING_SIGN_IN_KEY)

  try {
    await post('/api/auth/native-app/sign-in', { code, verifier: pending.verifier })
  } catch {
    window.location.assign(SIGN_IN_FAILED_PATH)
    return
  }
  await post('/api/auth/merge-anonymous').catch(() => {})
  try {
    window.sessionStorage.removeItem('veerify:post-auth-redirect')
  } catch {
    // Only a leftover from the login page.
  }
  // A full load: nothing cached for whoever was signed in before survives it.
  window.location.assign(isAppRelativePath(pending.redirect) ? pending.redirect : '/dashboard')
}
