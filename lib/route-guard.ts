/**
 * Pure routing helpers for `middleware/auth.global.ts`, kept free of Nuxt
 * imports so they can be unit tested.
 */

/** Dashboard/app routes. On public hosts (workspace subdomains, custom domains) they redirect to the root. */
export const PUBLIC_HOST_APP_ROUTES = [
  '/dashboard',
  '/settings',
  '/reports',
  '/feedback',
  '/help',
  '/workspace',
  '/project',
  '/login',
  '/signup',
  '/auth',
  '/onboarding',
  '/submissions',
  '/get-started',
  '/inbox',
  '/marketing',
  '/newsletter',
  '/device',
  '/app-sign-in',
  '/oauth',
  '/tasks',
  '/orders',
]

/** Routes that need a session on the app host. */
export const PROTECTED_ROUTES = [
  '/dashboard',
  '/settings',
  '/reports',
  '/feedback',
  '/help',
  '/workspace',
  '/project',
  '/onboarding',
  '/submissions',
  '/inbox',
  '/marketing',
  '/newsletter',
  '/tasks',
  '/orders',
]

export function matchesRoute(path: string, route: string) {
  return path === route || path.startsWith(`${route}/`)
}

export function isPublicHostAppRoute(path: string) {
  return PUBLIC_HOST_APP_ROUTES.some((route) => matchesRoute(path, route))
}

export function isProtectedRoute(path: string) {
  // Token-based feedback edit page is public even though /feedback is a protected prefix
  if (/^\/feedback\/[^/]+\/edit$/.test(path)) return false
  return PROTECTED_ROUTES.some((route) => matchesRoute(path, route))
}

/**
 * The dashboard changelog lives under `/dashboard/changelog` so the bare
 * `/changelog` path stays free for the public changelog of custom domains.
 * On the app host, old `/changelog...` links are forwarded.
 */
export function legacyChangelogRedirect(path: string, search = ''): string | null {
  if (!matchesRoute(path, '/changelog')) return null
  return `/dashboard${path}${search}`
}

/**
 * Likewise the dashboard roadmap lives at `/dashboard/roadmap` because bare
 * `/roadmap` is the public roadmap on custom domains. On the app host only,
 * a bare `/roadmap` is forwarded.
 */
export function legacyRoadmapRedirect(path: string, search = ''): string | null {
  if (!matchesRoute(path, '/roadmap')) return null
  return `/dashboard${path}${search}`
}

/**
 * The Inbox tool was called Support and lived under `/support`. Old links
 * (bookmarks, notification rows stored before the rename) are forwarded.
 */
export function legacySupportRedirect(path: string, search = ''): string | null {
  if (!matchesRoute(path, '/support')) return null
  return `/inbox${path.slice('/support'.length)}${search}`
}

/**
 * Feedback settings were a view of the board (`/feedback?view=settings&section=<id>`). They are their own page
 * now, `/feedback/settings?tab=<id>`; old links (bookmarks) are forwarded with the
 * rest of the query.
 */
export function legacyFeedbackSettingsRedirect(path: string, search = ''): string | null {
  if (path !== '/feedback' && path !== '/feedback/') return null
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  if (params.get('view') !== 'settings') return null
  const section = params.get('section')
  params.delete('view')
  params.delete('section')
  // The product filter belongs to the board, not to settings.
  params.delete('product')
  const next = new URLSearchParams()
  if (section) next.set('tab', section)
  for (const [key, value] of params) next.append(key, value)
  const query = next.toString()
  return `/feedback/settings${query ? `?${query}` : ''}`
}

/** Redirect target for a path on a public host, or null to render it. */
export function resolvePublicHostRedirect(path: string): string | null {
  return isPublicHostAppRoute(path) ? '/' : null
}
