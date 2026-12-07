import { createHmac, generateKeyPairSync } from 'node:crypto'
import { vi } from 'vitest'

/**
 * A fake GitHub for tests: a test App config (fresh RSA key) and a `fetch` stub that answers by method + path.
 * No real GitHub, key or secret is ever used. Tests build their config from `TEST_GITHUB_ENV` (never from
 * `process.env`, which may hold a real dev App), and `stubGithubEnv()` overrides every GitHub App variable and
 * GitHub URL (not the older OAuth login's `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, which the App code never reads).
 */
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })

export const TEST_GITHUB_PUBLIC_KEY = publicKey
export const TEST_GITHUB_WEBHOOK_SECRET = 'test-webhook-secret'
export const TEST_GITHUB_APP_ID = '424242'

export const TEST_GITHUB_ENV: Record<string, string> = {
  GITHUB_APP_ID: TEST_GITHUB_APP_ID,
  GITHUB_APP_SLUG: 'veerify-test',
  GITHUB_APP_CLIENT_ID: 'Iv23liTEST',
  GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
  GITHUB_APP_WEBHOOK_SECRET: TEST_GITHUB_WEBHOOK_SECRET,
  // Hosts that never resolve (RFC 2606): a call that a test forgot to mock fails here, never reaching GitHub.
  GITHUB_WEB_URL: 'https://github.invalid',
  GITHUB_API_URL: 'https://api.github.invalid',
}

/** Sets the test App env for the current test file (restored by `vi.unstubAllEnvs()`). */
export function stubGithubEnv() {
  for (const [key, value] of Object.entries(TEST_GITHUB_ENV)) vi.stubEnv(key, value)
}

export interface RecordedCall {
  method: string
  url: URL
  headers: Record<string, string>
  body: any
}

type Answer = { status?: number; body?: unknown } | undefined
type Handler = (call: RecordedCall) => Answer | Promise<Answer>

/**
 * Stubs global `fetch`. `routes` maps `"METHOD /path"` (path without query) to a handler or a fixed answer;
 * anything else answers 404. Returns the recorded calls.
 */
export function mockGithubFetch(routes: Record<string, Handler | { status?: number; body?: unknown }>) {
  const calls: RecordedCall[] = []
  const fetchMock = vi.fn(async (input: URL | string | Request, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : null
    const url = new URL(request ? request.url : String(input))
    const method = (init.method ?? request?.method ?? 'GET').toUpperCase()
    const given = init.headers ?? request?.headers ?? {}
    // Plain objects keep their casing (existing assertions read `headers.Authorization`); Headers are lower-case.
    const headers: Record<string, string> =
      given instanceof Headers || Array.isArray(given)
        ? Object.fromEntries(new Headers(given).entries())
        : { ...(given as Record<string, string>) }
    const rawBody = init.body ?? (request && method !== 'GET' ? await request.clone().text() : undefined)
    const call: RecordedCall = { method, url, headers, body: parseBody(rawBody) }
    calls.push(call)
    const route = routes[`${method} ${url.pathname}`]
    const answer = typeof route === 'function' ? await route(call) : route
    const status = answer?.status ?? (answer ? 200 : 404)
    const body = answer?.body ?? (answer ? null : { message: 'Not Found' })
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

function parseBody(raw: unknown) {
  if (raw === undefined || raw === null || raw === '') return undefined
  const text = String(raw)
  try {
    return JSON.parse(text)
  } catch {
    return Object.fromEntries(new URLSearchParams(text))
  }
}

/** `X-Hub-Signature-256` for a payload, as GitHub signs it. */
export function signWebhook(body: string, secret = TEST_GITHUB_WEBHOOK_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`
}
