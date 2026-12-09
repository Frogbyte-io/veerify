// RFC 7009 token revocation. A refresh token disconnects the app (its whole grant); always 200 for valid requests.
import { revokeOAuthToken } from '~/server/services/oauth/flow'
import { OAuthError } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight, oauthErrorBody, readOAuthParams, requireOAuthRateLimit } from '~/server/utils/oauth-http'

export default defineEventHandler(async (event) => {
  if (handleOAuthPreflight(event)) return null
  setResponseHeader(event, 'Cache-Control', 'no-store')
  try {
    if (event.method !== 'POST') throw new OAuthError('invalid_request', 'Use POST', 405)
    await requireOAuthRateLimit(event, 'oauth-revoke', 60, 60)
    const params = await readOAuthParams(event)
    if (typeof params.token !== 'string' || !params.token) throw new OAuthError('invalid_request', 'token is required')
    await revokeOAuthToken(params.token, typeof params.client_id === 'string' ? params.client_id : null)
    return {}
  } catch (error) {
    return oauthErrorBody(event, error)
  }
})
