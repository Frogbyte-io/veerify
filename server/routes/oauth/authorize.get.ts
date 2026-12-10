/**
 * OAuth authorization endpoint. Validates the request, stores it and sends the browser to the consent screen
 * (`/oauth/consent`). An unknown client or redirect URI is shown on Veerify and never redirected.
 */
import { startAuthorization } from '~/server/services/oauth/flow'
import { requireOAuthRateLimit } from '~/server/utils/oauth-http'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  try {
    await requireOAuthRateLimit(event, 'oauth-authorize', 60, 60)
  } catch {
    return sendRedirect(event, '/oauth/consent?error=rate_limited', 302)
  }
  const outcome = await startAuthorization(getQuery(event) as Record<string, unknown>)
  if (outcome.kind === 'redirect') return sendRedirect(event, outcome.url, 302)
  if (outcome.kind === 'error') {
    const query = new URLSearchParams({ error: outcome.error, error_description: outcome.description })
    return sendRedirect(event, `/oauth/consent?${query.toString()}`, 302)
  }
  return sendRedirect(event, `/oauth/consent?request=${encodeURIComponent(outcome.requestId)}`, 302)
})
