/**
 * HTTP helpers for the OAuth endpoints (`/oauth/*`, `/.well-known/oauth-*`): OAuth-shaped JSON errors, no-store
 * caching, open CORS (no cookies are read, so any origin may call them) and bounded form/JSON bodies.
 */
import type { H3Event } from 'h3'
import { OAuthError } from '~/server/services/oauth/protocol'
import { readRawBodyWithLimit } from './json-body-limit'
import { checkRateLimit } from './rate-limit'
import { createLogger } from './logger'

const logger = createLogger('oauth-http')

const MAX_BODY_BYTES = 64 * 1024

export function setOAuthCors(event: H3Event): void {
  setResponseHeader(event, 'Access-Control-Allow-Origin', '*')
  setResponseHeader(event, 'Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  setResponseHeader(event, 'Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version')
  setResponseHeader(event, 'Access-Control-Max-Age', 86400)
}

/** Answers a CORS preflight. Returns true when the request was one. */
export function handleOAuthPreflight(event: H3Event): boolean {
  setOAuthCors(event)
  if (event.method !== 'OPTIONS') return false
  setResponseStatus(event, 204)
  return true
}

export function oauthErrorBody(event: H3Event, error: unknown) {
  if (!(error instanceof OAuthError)) {
    // Unexpected (database, transaction): logged, so a generic server_error stays diagnosable. Never the message: a
    // query error's text embeds its bound parameters (token and code hashes, client metadata).
    logger.error('OAuth endpoint failed', {
      path: getRequestURL(event).pathname,
      errorName: error instanceof Error ? error.name : typeof error,
      code: (error as { code?: unknown })?.code ?? (error as { cause?: { code?: unknown } })?.cause?.code,
    })
  }
  const failure =
    error instanceof OAuthError ? error : new OAuthError('server_error', 'The request could not be completed', 500)
  setResponseStatus(event, failure.status)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { error: failure.code, error_description: failure.message }
}

/**
 * The request parameters: a form or JSON body (POST) or the query (GET). The body is read with a hard cap, chunked
 * or not, before parsing. Throws `OAuthError` on bad input.
 */
export async function readOAuthParams(event: H3Event): Promise<Record<string, unknown>> {
  if (event.method === 'GET') return getQuery(event) as Record<string, unknown>
  let raw: Buffer
  try {
    raw = await readRawBodyWithLimit(event, MAX_BODY_BYTES)
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode !== 413) throw error
    throw new OAuthError('invalid_request', 'Request body too large', 413)
  }
  const text = raw.toString('utf8')
  const type = (getRequestHeader(event, 'content-type') ?? '').toLowerCase()
  let body: unknown
  if (type.includes('application/json')) {
    try {
      body = JSON.parse(text)
    } catch {
      throw new OAuthError('invalid_request', 'The request body could not be parsed')
    }
  } else {
    body = Object.fromEntries(new URLSearchParams(text))
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new OAuthError('invalid_request', 'Expected a form or JSON body')
  }
  return body as Record<string, unknown>
}

export async function requireOAuthRateLimit(
  event: H3Event,
  identifier: string,
  maxRequests: number,
  windowSeconds: number
): Promise<void> {
  if (!(await checkRateLimit(event, { identifier, maxRequests, windowSeconds }))) {
    throw new OAuthError('invalid_request', 'Too many requests; try again later', 429)
  }
}
