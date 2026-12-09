/**
 * Pure helpers of the OAuth authorization server for MCP clients: URLs, metadata, PKCE, redirect URI and resource
 * rules, token formats. Plan: docs/plans/2026-12-09-dot-connection.md.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { OAUTH_SCOPES, OFFLINE_ACCESS } from '~/lib/oauth-scopes'

export const ACCESS_TOKEN_PREFIX = 'vfy_oat_'
export const REFRESH_TOKEN_PREFIX = 'vfy_ort_'
export const AUTH_CODE_PREFIX = 'vfy_oac_'

export const ACCESS_TOKEN_TTL_SECONDS = 3600
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 86_400
export const AUTH_CODE_TTL_SECONDS = 300
export const AUTH_REQUEST_TTL_SECONDS = 600

/** The issuer and base of every OAuth URL: the app host (`BETTER_AUTH_URL`), no trailing slash. */
export function oauthIssuer(): string {
  return (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
}

/** The protected resource: the MCP endpoint. */
export function mcpResourceUrl(issuer = oauthIssuer()): string {
  return `${issuer}/mcp`
}

export function protectedResourceMetadataUrl(issuer = oauthIssuer()): string {
  return `${issuer}/.well-known/oauth-protected-resource/mcp`
}

/** `WWW-Authenticate` for 401s at `/mcp`: lets MCP clients discover the authorization server (RFC 9728). */
export function mcpWwwAuthenticate(extra: Record<string, string> = {}): string {
  const params: Record<string, string> = {
    realm: 'veerify',
    resource_metadata: protectedResourceMetadataUrl(),
    ...extra,
  }
  return (
    'Bearer ' +
    Object.entries(params)
      .map(([key, value]) => `${key}="${value.replace(/["\\]/g, '')}"`)
      .join(', ')
  )
}

export function protectedResourceMetadata(issuer = oauthIssuer()) {
  return {
    resource: mcpResourceUrl(issuer),
    authorization_servers: [issuer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Veerify',
    resource_documentation: `${issuer}/llms.txt`,
  }
}

export function authorizationServerMetadata(issuer = oauthIssuer()) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...OAUTH_SCOPES, OFFLINE_ACCESS],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer}/llms.txt`,
  }
}

export function hashOAuthSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function generateOAuthSecret(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url')
}

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/
const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/

export function isValidCodeChallenge(challenge: string): boolean {
  return PKCE_CHALLENGE.test(challenge)
}

/** RFC 7636 S256: BASE64URL(SHA256(verifier)) === challenge, compared in constant time. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!PKCE_VERIFIER.test(verifier) || !PKCE_CHALLENGE.test(challenge)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
/** Parameters of an authorization response; a redirect URI that carries them could spoof one. */
const RESERVED_RESPONSE_PARAMS = ['code', 'state', 'iss', 'error', 'error_description', 'error_uri']

/** `OAUTH_REDIRECT_HOSTS`: comma-separated hosts (each also allows its subdomains). Empty: any host. */
export function allowedRedirectHosts(raw = process.env.OAUTH_REDIRECT_HOSTS): string[] {
  return (raw ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
}

function hostAllowed(hostname: string, allowlist: string[]): boolean {
  if (allowlist.length === 0) return true
  return allowlist.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`))
}

/**
 * A redirect URI a client may register: absolute, no fragment, no credentials, `https:` or `http:` on a loopback
 * host (native clients such as Claude Code), and within `OAUTH_REDIRECT_HOSTS` when that is set. Returns the
 * reason it is refused, or null.
 */
export function redirectUriProblem(value: unknown, allowlist = allowedRedirectHosts()): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return 'must be a URL'
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'must be an absolute URL'
  }
  if (url.hash || value.includes('#')) return 'must not contain a fragment'
  for (const reserved of RESERVED_RESPONSE_PARAMS) {
    if (url.searchParams.has(reserved)) return `must not contain the ${reserved} parameter`
  }
  if (url.username || url.password) return 'must not contain credentials'
  const loopback = LOOPBACK_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return 'must use https (http only on localhost)'
  }
  if (!hostAllowed(url.hostname.toLowerCase(), allowlist)) return 'host is not allowed on this server'
  return null
}

/**
 * The canonical audience for a `resource` parameter (RFC 8707), or null when it is not this server. ChatGPT sends
 * the host; MCP clients send the MCP URL. Both map to the MCP resource. A trailing slash is ignored.
 */
export function canonicalResource(raw: string | null | undefined, issuer = oauthIssuer()): string | null {
  if (typeof raw !== 'string' || !raw) return null
  const value = raw.replace(/\/+$/, '')
  if (value === issuer || value === mcpResourceUrl(issuer)) return mcpResourceUrl(issuer)
  return null
}

/** `redirect_uri` with the authorization response parameters, including `iss` (RFC 9207). */
export function buildRedirect(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, value)
  }
  // Always this server's issuer (RFC 9207), whatever the redirect URI or params say.
  url.searchParams.set('iss', oauthIssuer())
  return url.toString()
}

/** True when `clientId` names a Client ID Metadata Document: an https URL with a path and no fragment. */
export function isCimdClientId(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false
  try {
    const url = new URL(clientId)
    return url.protocol === 'https:' && url.pathname.length > 1 && !url.hash && !url.username && !url.password
  } catch {
    return false
  }
}

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'access_denied'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'server_error'

/** An OAuth protocol error, answered as `{ error, error_description }` (RFC 6749 §5.2). */
export class OAuthError extends Error {
  readonly code: OAuthErrorCode
  readonly status: number
  constructor(code: OAuthErrorCode, description: string, status = 400) {
    super(description)
    this.name = 'OAuthError'
    this.code = code
    this.status = status
  }
}
