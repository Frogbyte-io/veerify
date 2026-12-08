import type { H3Event } from 'h3'
import { deleteCookie, getCookie, setCookie } from 'h3'
import { getPublicBaseUrl } from '~/server/utils/device-http'
import {
  decodeInstallState,
  encodeInstallState,
  INSTALL_COOKIE,
  INSTALL_STATE_TTL_MS,
  type InstallState,
} from './install-state'

/** The cookie is only sent to the App's own endpoints (Setup URL and OAuth callback). */
const COOKIE_PATH = '/api/github/app'

function cookieOptions() {
  return {
    httpOnly: true,
    secure: getPublicBaseUrl().startsWith('https://') || process.env.NODE_ENV === 'production',
    // Lax: sent on the top-level redirects back from github.com, never on cross-site subrequests.
    sameSite: 'lax' as const,
    path: COOKIE_PATH,
  }
}

export function writeInstallCookie(event: H3Event, state: InstallState) {
  const maxAge = Math.max(1, Math.floor((state.expiresAt - Date.now()) / 1000))
  setCookie(event, INSTALL_COOKIE, encodeInstallState(state), {
    ...cookieOptions(),
    maxAge: Math.min(maxAge, INSTALL_STATE_TTL_MS / 1000),
  })
}

export function readInstallCookie(event: H3Event): InstallState | null {
  return decodeInstallState(getCookie(event, INSTALL_COOKIE))
}

export function clearInstallCookie(event: H3Event) {
  deleteCookie(event, INSTALL_COOKIE, cookieOptions())
}
