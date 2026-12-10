// RFC 9728 protected resource metadata for `/mcp` (root form; the path form is `oauth-protected-resource/mcp`).
import { protectedResourceMetadata } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight } from '~/server/utils/oauth-http'

export default defineEventHandler((event) => {
  if (handleOAuthPreflight(event)) return null
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return protectedResourceMetadata()
})
