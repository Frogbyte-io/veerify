/**
 * What the app does with a URL Android hands it (`appUrlOpen`). Any app on the phone can send one, so the URL is
 * hostile: only the sign-in handoff and links on the server's own origin do anything, and of `/api/…` only the
 * sign-in links that are emailed.
 */

import { ANDROID_APP_IDS, signedInUrlPrefix } from '~/lib/android-app'
import { isAppRelativePath } from '~/lib/app-path'

export type AppLink =
  | { kind: 'sign-in' }
  | { kind: 'page'; path: string }
  | { kind: 'load'; path: string }
  | { kind: 'ignore' }

const IGNORE: AppLink = { kind: 'ignore' }
const MAX_URL_LENGTH = 4096

const API_LINKS = [/^\/api\/auth\/magic-link\/verify$/, /^\/api\/auth\/verify-email$/]
const RESET_PASSWORD_LINK = /^\/api\/auth\/reset-password\/[A-Za-z0-9_-]+$/

/** Steps of flows whose cookies are in the browser; inside the app they would act for the app's session instead. */
const BROWSER_ONLY = /^\/(app-sign-in|oauth|device)(\/|$)/i

export function decideAppUrl(url: unknown, origin: string): AppLink {
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return IGNORE
  // Whitespace, control characters and backslashes are rewritten by URL parsers, never sent in a real link.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return IGNORE
  if (ANDROID_APP_IDS.some((app) => url.startsWith(signedInUrlPrefix(app)))) return { kind: 'sign-in' }

  const match = /^https?:\/\/([^/?#]*)([^?#]*)/i.exec(url)
  if (!match) return IGNORE
  const [, authority = '', rawPath = ''] = match
  if (authority.includes('@')) return IGNORE

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return IGNORE
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) return IGNORE
  if (parsed.username || parsed.password || parsed.origin !== origin) return IGNORE

  // The path must survive parsing unchanged (no dot segments) and hide no separators behind encoding.
  const path = parsed.pathname
  if ((rawPath || '/') !== path || /%(2e|2f|5c|25)/i.test(path) || path.includes('//')) return IGNORE

  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return IGNORE
  }

  const target = `${path}${parsed.search}${parsed.hash}`
  if (!isAppRelativePath(target)) return IGNORE
  if (/^\/api(\/|$)/i.test(decoded)) {
    const allowed = API_LINKS.some((link) => link.test(path)) || RESET_PASSWORD_LINK.test(path)
    return allowed ? { kind: 'load', path: target } : IGNORE
  }
  if (BROWSER_ONLY.test(decoded)) return IGNORE
  return { kind: 'page', path: target }
}
