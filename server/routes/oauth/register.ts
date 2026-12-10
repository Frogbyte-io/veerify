// RFC 7591 dynamic client registration. Public clients only (no secret); 20 registrations per hour per IP.
import { registerDynamicClient } from '~/server/services/oauth/clients'
import { OAuthError } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight, oauthErrorBody, readOAuthParams, requireOAuthRateLimit } from '~/server/utils/oauth-http'

export default defineEventHandler(async (event) => {
  if (handleOAuthPreflight(event)) return null
  try {
    if (event.method !== 'POST') throw new OAuthError('invalid_request', 'Use POST', 405)
    await requireOAuthRateLimit(event, 'oauth-register', 20, 3600)
    const metadata = await readOAuthParams(event)
    const client = await registerDynamicClient(metadata)
    setResponseStatus(event, 201)
    setResponseHeader(event, 'Cache-Control', 'no-store')
    return client
  } catch (error) {
    return oauthErrorBody(event, error)
  }
})
