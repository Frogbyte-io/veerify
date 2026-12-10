import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { grantedScopes, OAUTH_SCOPES, parseScopeParam } from '../lib/oauth-scopes'
import {
  authorizationServerMetadata,
  buildRedirect,
  canonicalResource,
  isCimdClientId,
  isValidCodeChallenge,
  mcpWwwAuthenticate,
  protectedResourceMetadata,
  redirectUriProblem,
  verifyPkce,
} from '../server/services/oauth/protocol'

const ISSUER = 'https://veerify.example'

describe('OAuth scopes', () => {
  it('an empty scope parameter means every scope; offline_access is dropped', () => {
    expect(parseScopeParam('')).toEqual({ scopes: [...OAUTH_SCOPES] })
    expect(parseScopeParam(undefined)).toEqual({ scopes: [...OAUTH_SCOPES] })
    expect(parseScopeParam('offline_access')).toEqual({ scopes: [...OAUTH_SCOPES] })
    expect(parseScopeParam('feedback:read offline_access')).toEqual({ scopes: ['feedback:read'] })
  })

  it('unknown scopes are an error', () => {
    expect(parseScopeParam('feedback:read admin')).toEqual({ error: 'Unknown scope: admin' })
    expect(parseScopeParam('openid')).toHaveProperty('error')
  })

  it('grants only what was both requested and chosen, and drops scopes missing their prerequisite', () => {
    expect(grantedScopes(['feedback:read'], ['feedback:read', 'tasks:write'])).toEqual(['feedback:read'])
    expect(grantedScopes([...OAUTH_SCOPES], ['tasks:write'])).toEqual([])
    expect(grantedScopes([...OAUTH_SCOPES], ['tasks:write', 'tasks:read'])).toEqual(['tasks:read', 'tasks:write'])
    expect(grantedScopes([...OAUTH_SCOPES], ['agents:handoff'])).toEqual([])
    expect(grantedScopes([...OAUTH_SCOPES], ['bogus'])).toEqual([])
  })
})

describe('PKCE', () => {
  const verifier = 'a'.repeat(43) + '-._~'
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  it('accepts the matching S256 verifier', () => {
    expect(isValidCodeChallenge(challenge)).toBe(true)
    expect(verifyPkce(verifier, challenge)).toBe(true)
  })

  it('refuses a wrong, short or plain verifier', () => {
    expect(verifyPkce('b'.repeat(43), challenge)).toBe(false)
    expect(verifyPkce('short', challenge)).toBe(false)
    expect(verifyPkce(verifier, verifier)).toBe(false)
    expect(isValidCodeChallenge('plain')).toBe(false)
  })
})

describe('redirect URIs', () => {
  it('allows https and loopback http', () => {
    expect(redirectUriProblem('https://chatgpt.com/connector_platform_oauth_redirect', [])).toBeNull()
    expect(redirectUriProblem('http://localhost:33418/callback', [])).toBeNull()
    expect(redirectUriProblem('http://127.0.0.1:5000/cb', [])).toBeNull()
  })

  it('refuses http elsewhere, fragments, credentials and junk', () => {
    expect(redirectUriProblem('http://evil.example/cb', [])).toMatch(/https/)
    expect(redirectUriProblem('https://a.example/cb#x', [])).toMatch(/fragment/)
    expect(redirectUriProblem('https://u:p@a.example/cb', [])).toMatch(/credentials/)
    expect(redirectUriProblem('javascript:alert(1)', [])).not.toBeNull()
    expect(redirectUriProblem('/relative', [])).not.toBeNull()
    expect(redirectUriProblem(42, [])).not.toBeNull()
  })

  it('applies OAUTH_REDIRECT_HOSTS (hosts and their subdomains)', () => {
    const allow = ['chatgpt.com']
    expect(redirectUriProblem('https://chatgpt.com/cb', allow)).toBeNull()
    expect(redirectUriProblem('https://x.chatgpt.com/cb', allow)).toBeNull()
    expect(redirectUriProblem('https://evilchatgpt.com/cb', allow)).toMatch(/not allowed/)
    expect(redirectUriProblem('http://localhost/cb', allow)).toMatch(/not allowed/)
  })
})

describe('resource and metadata', () => {
  let saved: string | undefined
  beforeEach(() => {
    saved = process.env.BETTER_AUTH_URL
    process.env.BETTER_AUTH_URL = `${ISSUER}/`
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.BETTER_AUTH_URL
    else process.env.BETTER_AUTH_URL = saved
  })

  it('maps the host and the MCP URL (with or without a trailing slash) to the MCP resource', () => {
    expect(canonicalResource(ISSUER)).toBe(`${ISSUER}/mcp`)
    expect(canonicalResource(`${ISSUER}/`)).toBe(`${ISSUER}/mcp`)
    expect(canonicalResource(`${ISSUER}/mcp/`)).toBe(`${ISSUER}/mcp`)
    expect(canonicalResource('https://other.example/mcp')).toBeNull()
    expect(canonicalResource(`${ISSUER}/api`)).toBeNull()
  })

  it('advertises what ChatGPT and the MCP spec require', () => {
    const as = authorizationServerMetadata()
    expect(as.issuer).toBe(ISSUER)
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.token_endpoint_auth_methods_supported).toEqual(['none'])
    expect(as.client_id_metadata_document_supported).toBe(true)
    expect(as.authorization_response_iss_parameter_supported).toBe(true)
    expect(as.scopes_supported).toContain('offline_access')
    expect(as.registration_endpoint).toBe(`${ISSUER}/oauth/register`)
    const pr = protectedResourceMetadata()
    expect(pr).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER] })
  })

  it('every authorization response carries iss (RFC 9207) and keeps the redirect query', () => {
    const url = new URL(buildRedirect('https://chatgpt.com/cb?x=1&iss=evil', { code: 'c', state: 's', missing: null }))
    expect(url.searchParams.get('iss')).toBe(ISSUER)
    expect(url.searchParams.get('x')).toBe('1')
    expect(url.searchParams.get('code')).toBe('c')
    expect(url.searchParams.has('missing')).toBe(false)
  })

  it('WWW-Authenticate points at the protected resource metadata', () => {
    expect(mcpWwwAuthenticate()).toBe(
      `Bearer realm="veerify", resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"`
    )
    expect(mcpWwwAuthenticate({ error: 'invalid_token' })).toContain('error="invalid_token"')
  })

  it('recognises CIMD client ids', () => {
    expect(isCimdClientId('https://chatgpt.com/oauth/client.json')).toBe(true)
    expect(isCimdClientId('https://chatgpt.com/')).toBe(false)
    expect(isCimdClientId('http://chatgpt.com/oauth/client.json')).toBe(false)
    expect(isCimdClientId('vfy_cli_123')).toBe(false)
  })
})
