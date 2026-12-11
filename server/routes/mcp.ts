/**
 * MCP endpoint for personal API keys (`claude mcp add --scope user --transport http veerify <host>/mcp
 * --header "Authorization: Bearer vfy_usr_…"`) and OAuth connections (`vfy_oat_` access tokens, e.g. ChatGPT
 * dots; docs/plans/2026-12-09-dot-connection.md). A key gets the full server; an OAuth token gets the small
 * connection server limited to its grant.
 *
 * Stateless Streamable HTTP: every POST gets a fresh McpServer + transport bound to the
 * request's credentials, with JSON responses and no SSE stream, so GET and DELETE are 405.
 * Only credential principals (bearer keys or OAuth tokens) are accepted; a cookie session gets 401.
 */
import type { H3Event } from 'h3'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { requireAuth, isCredentialPrincipal, type AuthSession } from '~/server/utils/auth-middleware'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { createVeerifyMcpServer } from '~/server/mcp/server'
import { createApiCaller } from '~/server/mcp/api-bridge'
import { readMcpJsonBody } from '~/server/mcp/request-body'
import { getPublicBaseUrl } from '~/server/utils/device-http'
import { getClientIp } from '~/server/utils/client-ip'
import { requireRateLimit } from '~/server/utils/rate-limit'
import { createConnectionMcpServer } from '~/server/mcp/connection/server'
import { resolveOAuthAccessToken } from '~/server/services/oauth/flow'
import { ACCESS_TOKEN_PREFIX, mcpWwwAuthenticate, oauthIssuer } from '~/server/services/oauth/protocol'

/** Includes `resource_metadata` so OAuth MCP clients (ChatGPT) can discover how to connect (RFC 9728). */
const wwwAuthenticate = (extra: Record<string, string> = {}) => mcpWwwAuthenticate(extra)
const OAUTH_RATE_LIMIT = { maxRequests: 600, windowSeconds: 60, identifier: 'oauth-grant' }
const CONTEXT_HEADERS = ['x-veerify-organization', 'x-veerify-project'] as const

/** Points a client without a key at Settings or device login, using the configured base URL. */
function missingKeyHint(): string {
  const baseUrl = getPublicBaseUrl()
  return `No valid API key. Create one in Settings → API keys, or use device login: POST ${baseUrl}/api/device/code`
}

async function requireCredentialPrincipal(event: H3Event): Promise<AuthSession> {
  let principal: AuthSession
  try {
    principal = await requireAuth(event)
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode === 401) {
      setResponseHeader(event, 'WWW-Authenticate', wwwAuthenticate())
      const failure = error as { data?: { error?: { details?: Record<string, unknown> } } }
      if (failure.data?.error) {
        failure.data.error.details = { ...failure.data.error.details, hint: missingKeyHint() }
      }
    }
    throw error
  }

  if (!isCredentialPrincipal(principal)) {
    setResponseHeader(event, 'WWW-Authenticate', wwwAuthenticate())
    throw createError({
      statusCode: 401,
      statusMessage: 'Unauthorized',
      data: createErrorResponse(
        ErrorCode.UNAUTHORIZED,
        'The MCP endpoint requires a personal API key (Bearer vfy_usr_…) or an OAuth access token',
        { hint: missingKeyHint() }
      ),
    })
  }
  return principal
}

/** The connection's `x-veerify-*` context headers, lowercased and trimmed; blank values are dropped. */
function readContextHeaders(event: H3Event): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of CONTEXT_HEADERS) {
    const value = getRequestHeader(event, name)?.trim()
    if (value) headers[name] = value
  }
  return headers
}

function readBearer(event: H3Event): string | null {
  const header = getRequestHeader(event, 'authorization')
  const match = header ? /^bearer\s+(.+)$/i.exec(header.trim()) : null
  return match?.[1]?.trim() || null
}

function invalidOAuthToken(event: H3Event): never {
  setResponseHeader(
    event,
    'WWW-Authenticate',
    wwwAuthenticate({ error: 'invalid_token', error_description: 'The access token is invalid, expired or revoked' })
  )
  throw createError({
    statusCode: 401,
    statusMessage: 'Unauthorized',
    data: createErrorResponse(ErrorCode.UNAUTHORIZED, 'Invalid, expired or revoked access token'),
  })
}

/**
 * Before the body is read: the token is live (a cheap lookup, without the All projects expansion) and its grant is
 * within the rate limit, so a bad or throttled request costs neither the body nor the full resolution.
 */
async function probeOAuthToken(event: H3Event, token: string): Promise<void> {
  const probe = await resolveOAuthAccessToken(token, { expandProjects: false })
  if (!probe) invalidOAuthToken(event)
  await requireRateLimit(event, { ...OAUTH_RATE_LIMIT, subject: probe.grant.id })
}

/** The connection server for a live OAuth access token (resolved once, as it is now); 401 otherwise. */
async function oauthConnectionServer(event: H3Event, token: string): Promise<McpServer> {
  const resolved = await resolveOAuthAccessToken(token)
  if (!resolved) invalidOAuthToken(event)
  return createConnectionMcpServer({
    user: { id: resolved.owner.id, name: resolved.owner.name, email: resolved.owner.email },
    grant: resolved.grant,
    tokenId: resolved.tokenId,
    baseUrl: oauthIssuer(),
  })
}

/** The full server for a personal API key (unchanged behaviour). */
async function apiKeyServer(event: H3Event): Promise<McpServer> {
  const principal = await requireCredentialPrincipal(event)
  const contextHeaders = readContextHeaders(event)
  const callApi = createApiCaller(getRequestHeader(event, 'authorization') ?? '', contextHeaders, {
    clientIp: getClientIp(event),
  })
  return createVeerifyMcpServer({
    principal,
    callApi,
    contextPinned: Object.keys(contextHeaders).length > 0,
  })
}

export default defineEventHandler(async (event) => {
  if (event.method !== 'POST') {
    setResponseHeader(event, 'Allow', 'POST')
    throw createError({
      statusCode: 405,
      statusMessage: 'Method Not Allowed',
      data: createErrorResponse(ErrorCode.METHOD_NOT_ALLOWED, 'The MCP endpoint is stateless and accepts only POST'),
    })
  }

  const bearer = readBearer(event)
  const oauth = bearer?.startsWith(ACCESS_TOKEN_PREFIX) ? bearer : null
  // Credentials are checked before the body is read; OAuth tokens never reach `requireAuth` (no `/api/` access).
  let server: McpServer
  let body: unknown
  if (oauth) {
    // A cheap 401 first, then the bounded body read, then the grant as it is now: permissions removed (or a
    // Disconnect) while a slow request was still uploading apply to that request.
    await probeOAuthToken(event, oauth)
    body = await readMcpJsonBody(event)
    server = await oauthConnectionServer(event, oauth)
  } else {
    server = await apiKeyServer(event)
    // Bounded read (413 above MCP_MAX_BODY_BYTES) before any transport exists.
    body = await readMcpJsonBody(event)
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })

  const res = event.node.res
  let closed = false
  const closeAll = () => {
    if (closed) return
    closed = true
    void transport.close().catch(() => {})
    void server.close().catch(() => {})
  }
  res.on('close', closeAll)

  try {
    await server.connect(transport)
    await transport.handleRequest(event.node.req, res, body)
  } catch (error) {
    closeAll()
    if (res.headersSent) {
      event._handled = true
      return
    }
    throw error
  }

  // The transport wrote the response itself; stop h3 from sending a second one.
  event._handled = true
})
