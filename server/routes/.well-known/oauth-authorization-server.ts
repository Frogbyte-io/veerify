// RFC 8414 authorization server metadata for MCP clients (docs/plans/2026-12-09-dot-connection.md).
import { authorizationServerMetadata } from '~/server/services/oauth/protocol'
import { handleOAuthPreflight } from '~/server/utils/oauth-http'

export default defineEventHandler((event) => {
  if (handleOAuthPreflight(event)) return null
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return authorizationServerMetadata()
})
