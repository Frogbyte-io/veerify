// RFC 9728 protected resource metadata for `/mcp`, at the path-suffixed location MCP clients try first.
import { protectedResourceMetadata } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight } from '~/server/utils/oauth-http'

export default defineEventHandler((event) => {
  if (handleOAuthPreflight(event)) return null
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return protectedResourceMetadata()
})
