import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { and, eq, inArray, like, sql } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, session, user, verification } from '../../server/database/schema/auth'
import { mockGithubFetch, stubGithubEnv } from '../helpers/github-mock'
import { settleBlockedBehind } from './task-fixtures'

/**
 * #227: a Veerify user created with GitHub sign-in could neither disconnect GitHub (better-auth keeps the last sign-in
 * method) nor hand that GitHub account to their other Veerify user (`disableImplicitLinking`, one GitHub account per
 * user). Real Postgres and better-auth's real OAuth callback, with a fake GitHub.
 */

// The fake App must be in the env before lib/auth reads it (at import).
stubGithubEnv()
// Keep the suite offline; the mocks record what would have been mailed.
vi.mock('~/lib/email', async (orig) => {
  const mod = (await orig()) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => {}) : v])
  )
})

type FakeEvent = {
  session: { user: { id: string; email?: string; name?: string }; session: { id: string } }
  headers: Record<string, string> | Headers
  body?: unknown
  setCookies?: string[]
}
const headerOf = (event: FakeEvent, name: string) =>
  event.headers instanceof Headers ? (event.headers.get(name) ?? undefined) : event.headers[name]
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.stubGlobal('getHeader', headerOf)
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('getRequestURL', () => new URL('http://localhost:3000/api/user/github-move'))
vi.stubGlobal('appendResponseHeader', (event: FakeEvent, _name: string, value: string) =>
  (event.setCookies ??= []).push(value)
)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireInteractiveSession: async (event: FakeEvent) => event.session,
}))

const { auth, handleAuthRequest } = await import('../../lib/auth')
const { sendPasswordResetEmail, sendGithubSignInMovedEmail, sendPasswordAddedEmail } = await import('~/lib/email')
const { decryptOAuthToken } = await import('better-auth/oauth2')
const moveRoute = (await import('../../server/api/user/github-move.post')).default as unknown as (
  event: FakeEvent
) => Promise<{ success: boolean; data: { url: string } }>

const passwordRoute = (await import('../../server/api/user/password.post')).default as unknown as (
  event: FakeEvent
) => Promise<{ success: boolean }>

const baseURL = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
const RETURN_PATH = '/settings?tab=integrations'
const createdEmails: string[] = []

function fakeGithub(profile: { id: number; login: string; email: string }, accessToken = `ghu_${profile.id}`) {
  return mockGithubFetch({
    'POST /login/oauth/access_token': {
      body: { access_token: accessToken, token_type: 'bearer', scope: 'read:user,user:email' },
    },
    'GET /user': {
      body: { id: profile.id, login: profile.login, name: profile.login, email: null, avatar_url: null },
    },
    'GET /user/emails': { body: [{ email: profile.email, primary: true, verified: true, visibility: 'private' }] },
  })
}

function cookiesOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

function post(path: string, body: unknown, cookie = '') {
  return handleAuthRequest(
    new Request(`${baseURL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseURL, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    })
  )
}

async function callback(state: string, cookie: string) {
  return handleAuthRequest(
    new Request(`${baseURL}/api/auth/callback/github?code=from-github&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    })
  )
}

/** A new Veerify user created by "Sign in with GitHub"; returns the user and its session cookie. */
async function signUpWithGithub(profile: { id: number; login: string; email: string }) {
  createdEmails.push(profile.email)
  fakeGithub(profile)
  const start = await post('/sign-in/social', { provider: 'github', callbackURL: '/dashboard' })
  expect(start.status, await start.clone().text()).toBe(200)
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? ''
  const done = await callback(state, cookiesOf(start))
  expect(done.headers.get('location')).not.toMatch(/error=/)
  const [created] = await db.select().from(user).where(eq(user.email, profile.email))
  return { user: created, cookie: cookiesOf(done) }
}

async function signUpWithPassword(email: string) {
  createdEmails.push(email)
  const response = await post('/sign-up/email', { name: 'Work me', email, password: 'a-long-password-123' })
  expect(response.status, await response.clone().text()).toBe(200)
  const [created] = await db.select().from(user).where(eq(user.email, email))
  return { user: created, cookie: cookiesOf(response) }
}

/** Settings → Integrations → Connect GitHub, through GitHub and back to better-auth's callback. */
async function connectGithub(cookie: string, profile: { id: number; login: string; email: string }) {
  fakeGithub(profile)
  const start = await post(
    '/link-social',
    { provider: 'github', callbackURL: RETURN_PATH, errorCallbackURL: `${RETURN_PATH}&github=link-failed` },
    cookie
  )
  expect(start.status, await start.clone().text()).toBe(200)
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? ''
  const done = await callback(state, [cookie, cookiesOf(start)].filter(Boolean).join('; '))
  expect(done.status).toBe(302)
  return new URL(done.headers.get('location') ?? '', baseURL)
}

/** Settings → Move GitHub to this account: the route starts Connect GitHub; returns its state and the browser cookie. */
async function startMove(user: { id: string }, cookie: string) {
  const event: FakeEvent = {
    session: { user: { id: user.id }, session: { id: await sessionIdOf(cookie) } },
    headers: new Headers({ cookie, origin: baseURL, 'sec-fetch-site': 'same-origin' }),
  }
  const started = await moveRoute(event)
  expect(started.success).toBe(true)
  const url = new URL(started.data.url)
  expect(url.host).toBe('github.com')
  const stateCookie = (event.setCookies ?? []).map((c) => c.split(';')[0]).join('; ')
  return { state: url.searchParams.get('state') ?? '', cookie: [cookie, stateCookie].filter(Boolean).join('; ') }
}

/** GitHub sends the browser back to better-auth's callback. */
async function returnFromGithub(
  started: { state: string; cookie: string },
  profile: { id: number; login: string; email: string },
  accessToken?: string
) {
  fakeGithub(profile, accessToken)
  const done = await callback(started.state, started.cookie)
  expect(done.status).toBe(302)
  return new URL(done.headers.get('location') ?? '', baseURL)
}

async function sessionIdOf(cookie: string) {
  const current = await auth.api.getSession({ headers: new Headers({ cookie }) })
  return current!.session.id
}

async function githubOwner(githubId: number) {
  const rows = await db
    .select({ userId: account.userId })
    .from(account)
    .where(and(eq(account.providerId, 'github'), eq(account.accountId, String(githubId))))
  return rows.map((row) => row.userId)
}

const userRow = async (id: string) => (await db.select().from(user).where(eq(user.id, id)))[0]

function newGithub(login: string) {
  const id = randomInt(1e8, 2 ** 40)
  return { id, login: `${login}-${id}`, email: `gh-move-${login}-${randomUUID()}@example.com` }
}

describe('GitHub-only users and moving GitHub between Veerify users (#227)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
    vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
      Object.assign(new Error(input.statusMessage), input)
    )
    vi.stubGlobal('getHeader', headerOf)
    vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
    vi.stubGlobal('getRequestURL', () => new URL('http://localhost:3000/api/user/github-move'))
    vi.stubGlobal('appendResponseHeader', (event: FakeEvent, _name: string, value: string) =>
      (event.setCookies ??= []).push(value)
    )
  })

  afterAll(async () => {
    const rows = await db.select({ id: user.id }).from(user).where(inArray(user.email, createdEmails))
    const ids = rows.map((row) => row.id)
    if (ids.length) {
      await db
        .delete(verification)
        .where(and(like(verification.identifier, 'github-move:%'), inArray(verification.value, ids)))
      await db.delete(user).where(inArray(user.id, ids))
    }
  })

  it('a GitHub-only user adds a password through the emailed link, then can disconnect GitHub', async () => {
    const github = newGithub('solo')
    const solo = await signUpWithGithub(github)

    // The last sign-in method stays.
    const refused = await post('/unlink-account', { providerId: 'github', accountId: String(github.id) }, solo.cookie)
    expect(refused.status).toBe(400)
    expect(((await refused.json()) as { code: string }).code).toBe('FAILED_TO_UNLINK_LAST_ACCOUNT')
    expect(await githubOwner(github.id)).toEqual([solo.user.id])

    // Settings asks for the password link (the same email as Forgot password), landing on /reset-password.
    vi.mocked(sendPasswordResetEmail).mockClear()
    const requested = await post(
      '/request-password-reset',
      { email: github.email, redirectTo: '/reset-password' },
      solo.cookie
    )
    expect(requested.status, await requested.clone().text()).toBe(200)
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1)
    const { resetUrl } = vi.mocked(sendPasswordResetEmail).mock.calls[0][0] as { resetUrl: string }

    // The emailed link checks the token and lands on our page with it.
    const landing = await handleAuthRequest(new Request(resetUrl))
    expect(landing.status).toBe(302)
    const page = new URL(landing.headers.get('location') ?? '', baseURL)
    expect(page.pathname).toBe('/reset-password')
    const token = page.searchParams.get('token') ?? ''
    expect(token).not.toBe('')

    const reset = await post('/reset-password', { token, newPassword: 'a-brand-new-password-1' })
    expect(reset.status, await reset.clone().text()).toBe(200)
    const signIn = await post('/sign-in/email', { email: github.email, password: 'a-brand-new-password-1' })
    expect(signIn.status).toBe(200)

    const unlinked = await post('/unlink-account', { providerId: 'github', accountId: String(github.id) }, solo.cookie)
    expect(unlinked.status, await unlinked.clone().text()).toBe(200)
    expect(await githubOwner(github.id)).toEqual([])
    expect(await userRow(solo.user.id)).toMatchObject({ githubId: null, githubLogin: null })
  })

  it('Connect GitHub alone never takes a GitHub account from another user', async () => {
    const github = newGithub('owned')
    const owner = await signUpWithGithub(github)
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)

    const location = await connectGithub(work.cookie, github)
    expect(location.searchParams.get('github')).toBe('link-failed')
    expect(location.searchParams.get('error')).toBe('account_already_linked_to_different_user')
    expect(await githubOwner(github.id)).toEqual([owner.user.id])
    expect(await userRow(owner.user.id)).toMatchObject({ githubId: String(github.id) })
  })

  it('Move GitHub to this account moves it in that GitHub round trip, with its new tokens, and tells the old user', async () => {
    const github = newGithub('mover')
    const personal = await signUpWithGithub(github)
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
    vi.mocked(sendGithubSignInMovedEmail).mockClear()

    const started = await startMove(work.user, work.cookie)
    const location = await returnFromGithub(started, github, 'ghu_fresh_after_move')
    expect(location.pathname).toBe('/settings')
    expect(location.searchParams.get('github')).toBe('moved')
    expect(location.searchParams.get('error')).toBeNull()

    expect(await githubOwner(github.id)).toEqual([work.user.id])
    expect(await userRow(work.user.id)).toMatchObject({ githubId: String(github.id), githubLogin: github.login })
    expect(await userRow(personal.user.id)).toMatchObject({ githubId: null, githubLogin: null })
    // better-auth stored the tokens of this callback on the moved row.
    const [row] = await db
      .select()
      .from(account)
      .where(and(eq(account.providerId, 'github'), eq(account.accountId, String(github.id))))
    expect(
      await decryptOAuthToken(
        row.accessToken!,
        (await auth.$context) as unknown as Parameters<typeof decryptOAuthToken>[1]
      )
    ).toBe('ghu_fresh_after_move')
    // The request is used up.
    expect(
      await db
        .select()
        .from(verification)
        .where(eq(verification.identifier, `github-move:${started.state}`))
    ).toHaveLength(0)
    await vi.waitFor(() => expect(sendGithubSignInMovedEmail).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendGithubSignInMovedEmail).mock.calls[0][0]).toMatchObject({
      to: github.email,
      githubLogin: github.login,
    })

    // Sign in with GitHub now opens the work account.
    fakeGithub(github)
    const start = await post('/sign-in/social', { provider: 'github', callbackURL: '/dashboard' })
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? ''
    const signedIn = await callback(state, cookiesOf(start))
    const token = cookiesOf(signedIn).match(/session_token=([^;.]+)/)?.[1]
    expect(token).toBeTruthy()
    const [newSession] = await db.select().from(session).where(eq(session.token, token!))
    expect(newSession.userId).toBe(work.user.id)
  })

  it('a move whose GitHub emails cannot be read still completes with the new tokens', async () => {
    const github = newGithub('noemails')
    const personal = await signUpWithGithub(github)
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
    const started = await startMove(work.user, work.cookie)
    mockGithubFetch({
      'POST /login/oauth/access_token': {
        body: { access_token: 'ghu_no_emails', token_type: 'bearer', scope: 'read:user,user:email' },
      },
      'GET /user': {
        body: { id: github.id, login: github.login, name: github.login, email: null, avatar_url: null },
      },
      'GET /user/emails': { status: 500, body: { message: 'down' } },
    })
    const done = await callback(started.state, started.cookie)
    const location = new URL(done.headers.get('location') ?? '', baseURL)
    expect(location.searchParams.get('error')).toBeNull()
    expect(location.searchParams.get('github')).toBe('moved')
    expect(await githubOwner(github.id)).toEqual([work.user.id])
    expect(await userRow(personal.user.id)).toMatchObject({ githubId: null })
    const [row] = await db
      .select()
      .from(account)
      .where(and(eq(account.providerId, 'github'), eq(account.accountId, String(github.id))))
    expect(
      await decryptOAuthToken(
        row.accessToken!,
        (await auth.$context) as unknown as Parameters<typeof decryptOAuthToken>[1]
      )
    ).toBe('ghu_no_emails')
  })

  it('a move request belongs to its own OAuth round trip: cancelled, expired or other ones never move anything', async () => {
    const github = newGithub('guarded')
    const personal = await signUpWithGithub(github)
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)

    // Cancelled on GitHub, then an ordinary Connect GitHub: another state, so no move.
    const cancelled = await startMove(work.user, work.cookie)
    const denied = await handleAuthRequest(
      new Request(
        `${baseURL}/api/auth/callback/github?error=access_denied&state=${encodeURIComponent(cancelled.state)}`,
        { headers: { cookie: cancelled.cookie } }
      )
    )
    expect(denied.headers.get('location')).toMatch(/error=access_denied/)
    let location = await connectGithub(work.cookie, github)
    expect(location.searchParams.get('error')).toBe('account_already_linked_to_different_user')
    expect(await githubOwner(github.id)).toEqual([personal.user.id])

    // Expired.
    const expired = await startMove(work.user, work.cookie)
    await db
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verification.identifier, `github-move:${expired.state}`))
    location = await returnFromGithub(expired, github)
    expect(location.searchParams.get('error')).toBe('account_already_linked_to_different_user')
    expect(await githubOwner(github.id)).toEqual([personal.user.id])

    // Another user's browser cannot use the state: better-auth checks it against the state cookie.
    const stolen = await startMove(work.user, work.cookie)
    const thief = await signUpWithPassword(`gh-move-thief-${randomUUID()}@example.com`)
    fakeGithub(github)
    const replay = await callback(stolen.state, thief.cookie)
    expect(replay.headers.get('location')).toMatch(/error=/)
    expect(await githubOwner(github.id)).toEqual([personal.user.id])

    // A free GitHub account on a Move round trip just links normally.
    const free = await startMove(work.user, work.cookie)
    const other = newGithub('free')
    location = await returnFromGithub(free, other)
    expect(location.searchParams.get('error')).toBeNull()
    expect(location.searchParams.get('github')).toBeNull()
    expect(await githubOwner(other.id)).toEqual([work.user.id])
    expect(await githubOwner(github.id)).toEqual([personal.user.id])
  })

  it('a move into an account that already has another GitHub account is refused with its own error', async () => {
    const github = newGithub('wanted')
    const personal = await signUpWithGithub(github)
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)

    // A move started before the work account connected another GitHub account.
    const started = await startMove(work.user, work.cookie)
    const existing = newGithub('existing')
    await connectGithub(work.cookie, existing)

    // The route now refuses up front…
    await expect(
      moveRoute({
        session: { user: { id: work.user.id }, session: { id: await sessionIdOf(work.cookie) } },
        headers: new Headers({ cookie: work.cookie }),
      })
    ).rejects.toMatchObject({ statusCode: 409 })

    // …and the callback of the earlier round trip re-checks.
    const location = await returnFromGithub(started, github)
    expect(location.searchParams.get('error')).toBe('target_has_github')
    expect(await githubOwner(github.id)).toEqual([personal.user.id])
    expect(await githubOwner(existing.id)).toEqual([work.user.id])
  })

  it('one GitHub account per user: a second Connect GitHub (another tab, or a move round trip) is refused', async () => {
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
    const first = newGithub('first')
    const second = newGithub('second')
    createdEmails.push(first.email, second.email)

    // Two tabs both showed "Connect GitHub"; the first one links.
    const tabOne = await post(
      '/link-social',
      { provider: 'github', callbackURL: RETURN_PATH, errorCallbackURL: `${RETURN_PATH}&github=link-failed` },
      work.cookie
    )
    const tabOneState = new URL(((await tabOne.json()) as { url: string }).url).searchParams.get('state') ?? ''
    const pendingMove = await startMove(work.user, work.cookie)
    expect((await connectGithub(work.cookie, first)).searchParams.get('error')).toBeNull()

    // The second tab comes back with another GitHub account.
    fakeGithub(second)
    const late = await callback(tabOneState, [work.cookie, cookiesOf(tabOne)].join('; '))
    const lateLocation = new URL(late.headers.get('location') ?? '', baseURL)
    expect(lateLocation.searchParams.get('github')).toBe('link-failed')
    expect(lateLocation.searchParams.get('error')).toBe('target_has_github')

    // A move round trip started earlier, returning with a free GitHub account, is refused the same way.
    const third = newGithub('third')
    const moveLocation = await returnFromGithub(pendingMove, third)
    expect(moveLocation.searchParams.get('error')).toBe('target_has_github')

    const rows = await db
      .select({ accountId: account.accountId })
      .from(account)
      .where(and(eq(account.userId, work.user.id), eq(account.providerId, 'github')))
    expect(rows).toEqual([{ accountId: String(first.id) }])
    expect(await userRow(work.user.id)).toMatchObject({ githubId: String(first.id) })
  })

  it('the move request route refuses cross-site requests', async () => {
    const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
    await expect(
      moveRoute({
        session: { user: { id: work.user.id }, session: { id: await sessionIdOf(work.cookie) } },
        headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
      })
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(
      await db
        .select()
        .from(verification)
        .where(and(like(verification.identifier, 'github-move:%'), eq(verification.value, work.user.id)))
    ).toHaveLength(0)
  })

  it('Disconnect’s password dialog: a GitHub-only user sets a password in Settings, then unlinks GitHub', async () => {
    const github = newGithub('dialog')
    const solo = await signUpWithGithub(github)
    vi.mocked(sendPasswordAddedEmail).mockClear()
    const sessionId = await sessionIdOf(solo.cookie)
    const event = (password: unknown, headers: Record<string, string> = {}): FakeEvent => ({
      session: { user: { id: solo.user.id, email: github.email, name: 'Solo' }, session: { id: sessionId } },
      headers: new Headers({ cookie: solo.cookie, origin: baseURL, 'sec-fetch-site': 'same-origin', ...headers }),
      body: { password },
    })

    await expect(passwordRoute(event('short'))).rejects.toMatchObject({ statusCode: 400 })
    await expect(passwordRoute(event('a-long-password-123', { 'sec-fetch-site': 'cross-site' }))).rejects.toMatchObject(
      { statusCode: 403 }
    )

    expect(await passwordRoute(event('a-dialog-password-1'))).toMatchObject({ success: true })
    await vi.waitFor(() => expect(sendPasswordAddedEmail).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendPasswordAddedEmail).mock.calls[0][0]).toMatchObject({ to: github.email })
    const signIn = await post('/sign-in/email', { email: github.email, password: 'a-dialog-password-1' })
    expect(signIn.status).toBe(200)

    // Only a first password: changing one needs the current password (better-auth change-password).
    await expect(passwordRoute(event('another-password-12'))).rejects.toMatchObject({ statusCode: 409 })

    const unlinked = await post('/unlink-account', { providerId: 'github', accountId: String(github.id) }, solo.cookie)
    expect(unlinked.status, await unlinked.clone().text()).toBe(200)
    expect(await githubOwner(github.id)).toEqual([])
  })

  it('setting a first password needs a recent sign-in', async () => {
    const github = newGithub('stale')
    const solo = await signUpWithGithub(github)
    // Signed in two days ago (better-auth's fresh age is one day).
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600_000)
    await db
      .update(session)
      .set({ createdAt: twoDaysAgo, updatedAt: twoDaysAgo })
      .where(eq(session.userId, solo.user.id))
    await expect(
      passwordRoute({
        session: { user: { id: solo.user.id, email: github.email }, session: { id: await sessionIdOf(solo.cookie) } },
        headers: new Headers({ cookie: solo.cookie, origin: baseURL }),
        body: { password: 'a-long-password-123' },
      })
    ).rejects.toMatchObject({ statusCode: 403, data: { error: { details: { code: 'SESSION_NOT_FRESH' } } } })
    expect(
      await db
        .select()
        .from(account)
        .where(and(eq(account.userId, solo.user.id), eq(account.providerId, 'credential')))
    ).toHaveLength(0)
  })

  describe('requests at the same moment (#234)', () => {
    const row = (userId: string, providerId: string, accountId: string, password?: string) => ({
      id: randomUUID(),
      userId,
      providerId,
      accountId,
      password,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const accountsOf = (userId: string, providerId: string) =>
      db
        .select({ accountId: account.accountId })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))

    it('a second GitHub account that got past the look-up is refused as usual', async () => {
      const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
      const [first, second] = [newGithub('race-one'), newGithub('race-two')]
      // The other browser's link is not committed yet, so this one's look-up finds nothing.
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.insert(account).values(row(work.user.id, 'github', String(first.id)))
        },
        () => connectGithub(work.cookie, second)
      )
      expect(settled).toMatchObject({ status: 'fulfilled' })
      const location = (settled as PromiseFulfilledResult<URL>).value
      expect(location.searchParams.get('github')).toBe('link-failed')
      expect(location.searchParams.get('error')).toBe('target_has_github')
      expect(await accountsOf(work.user.id, 'github')).toEqual([{ accountId: String(first.id) }])
      expect((await userRow(work.user.id))!.githubId).not.toBe(String(second.id))
    })

    it('a move waits for a link of the target that is finishing, and is refused', async () => {
      const wanted = newGithub('race-wanted')
      const personal = await signUpWithGithub(wanted)
      const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
      const started = await startMove(work.user, work.cookie)
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.insert(account).values(row(work.user.id, 'github', String(newGithub('race-first').id)))
        },
        () => returnFromGithub(started, wanted)
      )
      expect((settled as PromiseFulfilledResult<URL>).value.searchParams.get('error')).toBe('target_has_github')
      expect(await githubOwner(wanted.id)).toEqual([personal.user.id])
    })

    it('a second first password answers 409, and a password reset too', async () => {
      const github = newGithub('race-password')
      const solo = await signUpWithGithub(github)
      const sessionId = await sessionIdOf(solo.cookie)
      const held = row(solo.user.id, 'credential', solo.user.id, 'held-hash')
      const settled = await settleBlockedBehind(
        async (tx) => {
          await tx.insert(account).values(held)
        },
        () =>
          passwordRoute({
            session: { user: { id: solo.user.id, email: github.email, name: 'Solo' }, session: { id: sessionId } },
            headers: new Headers({ cookie: solo.cookie, origin: baseURL, 'sec-fetch-site': 'same-origin' }),
            body: { password: 'a-racing-password-1' },
          })
      )
      expect(settled).toMatchObject({ status: 'rejected', reason: { statusCode: 409 } })
      expect(await accountsOf(solo.user.id, 'credential')).toHaveLength(1)

      await db.delete(account).where(eq(account.id, held.id))
      const token = randomUUID()
      await db.insert(verification).values({
        id: randomUUID(),
        identifier: `reset-password:${token}`,
        value: solo.user.id,
        expiresAt: new Date(Date.now() + 60_000),
      })
      const reset = () => post('/reset-password', { token, newPassword: 'a-reset-password-1' })
      const refused = await settleBlockedBehind(async (tx) => {
        await tx.insert(account).values({ ...held, id: randomUUID() })
      }, reset)
      expect((refused as PromiseFulfilledResult<Response>).value.status).toBe(409)
      // The link was not used up: trying again replaces the password.
      expect((await reset()).status).toBe(200)
      expect(await accountsOf(solo.user.id, 'credential')).toHaveLength(1)
      expect((await post('/sign-in/email', { email: github.email, password: 'a-reset-password-1' })).status).toBe(200)
    })

    it('the migration before the indexes stops with an explanation when a user has duplicates', async () => {
      const check = readFileSync(
        new URL('../../server/database/migrations/0136_account_per_user_check.sql', import.meta.url),
        'utf8'
      )
      const work = await signUpWithPassword(`gh-move-work-${randomUUID()}@example.com`)
      const run = (duplicate: boolean) =>
        db
          .transaction(async (tx) => {
            await tx.execute(sql.raw('DROP INDEX "account_user_credential_idx"'))
            if (duplicate) await tx.insert(account).values(row(work.user.id, 'credential', work.user.id))
            await tx.execute(sql.raw(check))
            throw new Error('passed')
          })
          .catch((error: unknown) => String((error as { cause?: { message?: string } }).cause?.message ?? error))
      expect(await run(false)).toContain('passed')
      expect(await run(true)).toContain('several passwords')
    })
  })
})
