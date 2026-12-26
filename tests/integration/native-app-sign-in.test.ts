import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { session, user, verification } from '../../server/database/schema/auth'

/**
 * The Android app's sign-in handoff: real Postgres, the real `POST /api/user/app-sign-in` handler and better-auth's
 * real request handling for `POST /api/auth/native-app/sign-in`.
 */

vi.mock('~/lib/email', async (orig) => {
  const mod = (await orig()) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => {}) : v])
  )
})

type FakeEvent = { headers: Record<string, string>; body?: unknown; node: { req: { headers: Record<string, string> } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.stubGlobal('getHeader', (event: FakeEvent, name: string) => event.headers[name])
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('getRequestURL', () => new URL('http://localhost:3000/api/user/app-sign-in'))
vi.stubGlobal('setResponseHeader', () => {})

const { auth, handleAuthRequest } = await import('../../lib/auth')
const { default: createCode } = (await import('../../server/api/user/app-sign-in.post')) as unknown as {
  default: (event: FakeEvent) => Promise<{ data: { url: string } }>
}
const { APP_SIGN_IN_PREFIX, consumeAppSignInCode, createAppSignInCode } =
  await import('../../server/services/auth/native-app-sign-in')

const baseURL = 'http://localhost:3000'
const createdEmails: string[] = []
const event = (headers: Record<string, string>, body: unknown): FakeEvent => ({
  headers,
  body,
  node: { req: { headers } },
})

beforeAll(async () => {
  // better-auth switches these off under test; production runs with them.
  const context = await auth.$context
  context.skipOriginCheck = false
  context.skipCSRFCheck = false
})

afterAll(async () => {
  const rows = await db.select({ id: user.id }).from(user).where(inArray(user.email, createdEmails))
  if (rows.length)
    await db.delete(user).where(
      inArray(
        user.id,
        rows.map((row) => row.id)
      )
    )
  await db.delete(verification).where(like(verification.identifier, `${APP_SIGN_IN_PREFIX}%`))
})

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return handleAuthRequest(
    new Request(`${baseURL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseURL, ...headers },
      body: JSON.stringify(body),
    })
  )
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

const sessionOf = (cookie: string) => auth.api.getSession({ headers: new Headers({ cookie }) })

async function browserSignIn() {
  const email = `app-sign-in-${randomUUID()}@example.com`
  createdEmails.push(email)
  const response = await post('/sign-up/email', { email, name: 'App User', password: 'a-long-password-123' })
  expect(response.status, await response.clone().text()).toBe(200)
  const cookie = cookiesOf(response)
  const current = (await sessionOf(cookie))!
  return { cookie, userId: current.user.id, sessionId: current.session.id }
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

async function codeFor(browser: { cookie: string }, challenge: string) {
  const { data } = await createCode(
    event({ cookie: browser.cookie, origin: baseURL }, { challenge, app: 'io.veerify.app' })
  )
  expect(data.url).toMatch(/^io\.veerify\.app:\/\/signed-in\?code=[A-Za-z0-9_-]{43}$/)
  return data.url.split('code=')[1]!
}

const exchange = (code: unknown, verifier: unknown, headers?: Record<string, string>) =>
  post('/native-app/sign-in', { code, verifier }, headers)

async function expectRefused(response: Response) {
  expect(response.status).toBe(401)
  expect(((await response.json()) as { code: string }).code).toBe('APP_SIGN_IN_FAILED')
  expect(response.headers.getSetCookie().join()).not.toContain('session_token')
}

describe('native app sign-in', () => {
  it('gives the app its own session, as old as the browser sign-in, and only once', async () => {
    const browser = await browserSignIn()
    const signedInAt = new Date(Date.now() - 48 * 60 * 60_000)
    await db.update(session).set({ createdAt: signedInAt }).where(eq(session.id, browser.sessionId))
    const { verifier, challenge } = pkce()
    const code = await codeFor(browser, challenge)

    // Only hashes are stored.
    const stored = await db
      .select()
      .from(verification)
      .where(like(verification.identifier, `${APP_SIGN_IN_PREFIX}%`))
    expect(JSON.stringify(stored)).not.toContain(code)
    expect(JSON.stringify(stored)).not.toContain(verifier)

    const response = await exchange(code, verifier)
    expect(response.status, await response.clone().text()).toBe(200)
    expect(response.headers.getSetCookie().join()).toContain('session_token_multi-')
    const appCookie = cookiesOf(response)
    const app = (await sessionOf(appCookie))!
    expect(app.user.id).toBe(browser.userId)
    expect(app.session.id).not.toBe(browser.sessionId)
    const [row] = await db.select().from(session).where(eq(session.id, app.session.id))
    expect(row!.createdAt.getTime()).toBe(signedInAt.getTime())
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 24 * 60 * 60_000)

    await expectRefused(await exchange(code, verifier))

    // Signing out in the browser leaves the app signed in.
    const out = await post('/sign-out', {}, { cookie: browser.cookie })
    expect(out.status, await out.clone().text()).toBe(200)
    expect(await sessionOf(browser.cookie)).toBeNull()
    expect((await sessionOf(appCookie))?.session.id).toBe(app.session.id)
  })

  it('burns the code on a wrong verifier', async () => {
    const browser = await browserSignIn()
    const { verifier, challenge } = pkce()
    const code = await codeFor(browser, challenge)
    await expectRefused(await exchange(code, pkce().verifier))
    await expectRefused(await exchange(code, verifier))
    const next = await codeFor(browser, challenge)
    await expectRefused(await exchange(next, undefined))
    await expectRefused(await exchange(next, verifier))
    await expectRefused(await exchange(12, verifier))
    expect(await db.select().from(session).where(eq(session.userId, browser.userId))).toHaveLength(1)
  })

  it('refuses an expired code', async () => {
    const browser = await browserSignIn()
    const { verifier, challenge } = pkce()
    const then = new Date(Date.now() - 2 * 60_000)
    const { code } = await createAppSignInCode({ ...browser, challenge }, then)
    await expectRefused(await exchange(code, verifier))
  })

  it('refuses once the browser session is signed out or expired', async () => {
    const browser = await browserSignIn()
    const { verifier, challenge } = pkce()

    const expired = await codeFor(browser, challenge)
    await db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.id, browser.sessionId))
    await expectRefused(await exchange(expired, verifier))

    const other = await browserSignIn()
    const signedOut = await codeFor(other, challenge)
    await db.delete(session).where(and(eq(session.id, other.sessionId), eq(session.userId, other.userId)))
    await expectRefused(await exchange(signedOut, verifier))
  })

  it('lets one of two exchanges at once win', async () => {
    const browser = await browserSignIn()
    const { verifier, challenge } = pkce()
    const code = await codeFor(browser, challenge)
    const results = await Promise.all([
      consumeAppSignInCode({ code, verifier }),
      consumeAppSignInCode({ code, verifier }),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it("is covered by better-auth's origin check, with and without cookies, and is rate limited", async () => {
    const browser = await browserSignIn()
    const { verifier, challenge } = pkce()
    const code = await codeFor(browser, challenge)

    const foreign = await exchange(code, verifier, { origin: 'https://evil.example', cookie: 'x=1' })
    expect(foreign.status).toBe(403)
    const crossSite = await exchange(code, verifier, {
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'cors',
    })
    expect(crossSite.status).toBe(403)
    // Neither used the code up.
    expect((await exchange(code, verifier)).status).toBe(200)

    const context = await auth.$context
    context.rateLimit.enabled = true
    try {
      const statuses: number[] = []
      for (let i = 0; i < 11; i++) {
        statuses.push((await exchange('x', 'y', { 'x-forwarded-for': '203.0.113.9' })).status)
      }
      expect(statuses).toEqual([...Array(10).fill(401), 429])
    } finally {
      context.rateLimit.enabled = false
    }
  })

  it('wants a same-origin browser session to make a code', async () => {
    const browser = await browserSignIn()
    const body = { challenge: pkce().challenge, app: 'io.veerify.app' }
    await expect(createCode(event({ origin: baseURL }, body))).rejects.toMatchObject({ statusCode: 401 })
    await expect(
      createCode(event({ cookie: browser.cookie, origin: 'https://evil.example' }, body))
    ).rejects.toMatchObject({ statusCode: 403 })
    for (const bad of [{ ...body, app: 'com.evil.app' }, { ...body, challenge: 'short' }, {}]) {
      await expect(createCode(event({ cookie: browser.cookie, origin: baseURL }, bad))).rejects.toMatchObject({
        statusCode: 400,
      })
    }
  })
})
