// OAuth token endpoint: authorization_code (PKCE) and refresh_token. Public clients (`client_id` in the body).
import { exchangeAuthorizationCode, refreshAccessToken } from '~/server/services/oauth/flow'
import { OAuthError } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight, oauthErrorBody, readOAuthParams, requireOAuthRateLimit } from '~/server/utils/oauth-http'

export default defineEventHandler(async (event) => {
  if (handleOAuthPreflight(event)) return null
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  try {
    if (event.method !== 'POST') throw new OAuthError('invalid_request', 'Use POST', 405)
    await requireOAuthRateLimit(event, 'oauth-token', 120, 60)
    const params = await readOAuthParams(event)
    if (typeof params.client_secret === 'string' && params.client_secret) {
      throw new OAuthError('invalid_client', 'This server only has public clients; do not send a client_secret', 401)
    }
    if (params.grant_type === 'authorization_code') return await exchangeAuthorizationCode(params)
    if (params.grant_type === 'refresh_token') return await refreshAccessToken(params)
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
  } catch (error) {
    return oauthErrorBody(event, error)
  }
})
