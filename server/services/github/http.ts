import type { GithubAppConfig } from './config'

/**
 * One way to call GitHub: REST with the API version pinned, a timeout, and errors that never carry a response
 * body (which could echo a token) or a credential.
 */
export class GithubApiError extends Error {
  /** HTTP status, or 0 when GitHub could not be reached. */
  readonly status: number
  /** From `Retry-After` (seconds), when GitHub sent it. */
  readonly retryAfterMs: number | null
  /** From `x-ratelimit-reset` (epoch ms), when GitHub sent it. */
  readonly rateLimitReset: number | null
  /** A primary or secondary rate limit (429, or 403 with no requests left or a `Retry-After`). */
  readonly rateLimited: boolean

  constructor(
    status: number,
    message: string,
    details: { retryAfterMs?: number | null; rateLimitReset?: number | null; rateLimited?: boolean } = {}
  ) {
    super(message)
    this.name = 'GithubApiError'
    this.status = status
    this.retryAfterMs = details.retryAfterMs ?? null
    this.rateLimitReset = details.rateLimitReset ?? null
    this.rateLimited = details.rateLimited ?? false
  }
}

/** The rate-limit headers of a response (header values only, never the body). */
export function rateLimitOf(headers: Headers) {
  const number = (name: string) => {
    const value = headers.get(name)
    if (value === null || value.trim() === '') return null
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  const retryAfter = number('retry-after')
  const reset = number('x-ratelimit-reset')
  return {
    limit: number('x-ratelimit-limit'),
    remaining: number('x-ratelimit-remaining'),
    resetAt: reset === null ? null : reset * 1000,
    retryAfterMs: retryAfter === null ? null : Math.max(0, retryAfter * 1000),
  }
}

type QuotaObserver = (key: string, quota: ReturnType<typeof rateLimitOf>) => void
let quotaObserver: QuotaObserver | null = null

/** Registers who keeps the rate-limit headers of responses made with a `quotaKey` (`quota.ts`). */
export function observeGithubQuota(observer: QuotaObserver | null) {
  quotaObserver = observer
}

/** Why a request never got an answer: a code such as ENOTFOUND or TimeoutError, never a message or body. */
const NETWORK_REASONS = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'TimeoutError',
  'AbortError',
  'TypeError',
])
function networkReason(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause
  const code = cause && typeof cause.code === 'string' ? cause.code : error instanceof Error ? error.name : ''
  return NETWORK_REASONS.has(code) ? code : 'unknown'
}

export const GITHUB_API_VERSION = '2022-11-28'
const TIMEOUT_MS = 15_000

export type GithubAuth =
  | { kind: 'app'; jwt: string }
  | { kind: 'installation'; token: string }
  | { kind: 'user'; token: string }
  | { kind: 'basic'; username: string; password: string }
  | { kind: 'none' }

export interface GithubRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** Path on the API (`/app/installations/1`), or an absolute URL on the web host (OAuth). */
  path: string
  auth: GithubAuth
  query?: Record<string, string | number>
  body?: unknown
  /** Overrides `Accept` (GitHub's OAuth endpoints on the web host answer form-encoded without `application/json`). */
  accept?: string
  /** Sent as `If-None-Match`: a `304` answer comes back as status 304 with no data instead of an error. */
  etag?: string
  /** The installation row whose rate limit this request counts against (`quota.ts`). */
  quotaKey?: string
}

export interface GithubResponse<T> {
  status: number
  data: T
  headers: Headers
}

function authorization(auth: GithubAuth): string | null {
  switch (auth.kind) {
    case 'app':
      return `Bearer ${auth.jwt}`
    case 'installation':
    case 'user':
      return `Bearer ${auth.token}`
    case 'basic':
      return `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`
    default:
      return null
  }
}

export async function githubRequest<T = unknown>(
  config: Pick<GithubAppConfig, 'apiUrl'>,
  request: GithubRequest
): Promise<GithubResponse<T>> {
  const url = new URL(/^https?:\/\//.test(request.path) ? request.path : `${config.apiUrl}${request.path}`)
  for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, String(value))

  const headers: Record<string, string> = {
    Accept: request.accept ?? 'application/vnd.github+json',
    'User-Agent': 'Veerify',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
  }
  const auth = authorization(request.auth)
  if (auth) headers.Authorization = auth
  if (request.body !== undefined) headers['Content-Type'] = 'application/json'
  if (request.etag) headers['If-None-Match'] = request.etag

  let response: Response
  try {
    response = await fetch(url, {
      method: request.method ?? 'GET',
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      // A 301 (a renamed or transferred repository) is an answer of its own, never followed with the token.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    throw new GithubApiError(
      0,
      `GitHub could not be reached (${request.method ?? 'GET'} ${url.pathname}): ${networkReason(error)}`
    )
  }

  const quota = rateLimitOf(response.headers)
  if (request.quotaKey && quotaObserver) quotaObserver(request.quotaKey, quota)
  if (response.status === 304 && request.etag) {
    await response.body?.cancel().catch(() => undefined)
    return { status: 304, data: null as T, headers: response.headers }
  }
  if (!response.ok) {
    // Drain the body without reading it into any message.
    await response.body?.cancel().catch(() => undefined)
    const rateLimited =
      response.status === 429 || (response.status === 403 && (quota.remaining === 0 || quota.retryAfterMs !== null))
    throw new GithubApiError(response.status, `GitHub answered ${response.status} (${url.pathname})`, {
      retryAfterMs: quota.retryAfterMs,
      rateLimitReset: quota.resetAt,
      rateLimited,
    })
  }

  let text = ''
  if (response.status !== 204) {
    try {
      text = await response.text()
    } catch {
      // The connection broke while the body streamed in.
      throw new GithubApiError(0, `GitHub could not be reached (${request.method ?? 'GET'} ${url.pathname})`)
    }
  }
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      throw new GithubApiError(502, `GitHub sent an unreadable answer (${url.pathname})`)
    }
  }
  return { status: response.status, data: data as T, headers: response.headers }
}
