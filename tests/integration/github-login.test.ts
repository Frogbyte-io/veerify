import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, session, user } from '../../server/database/schema/auth'
import { mockGithubFetch, stubGithubEnv, TEST_GITHUB_ENV } from '../helpers/github-mock'

// The fake App must be in the env before lib/auth reads it (at import).
stubGithubEnv()
// lib/auth sends a verification mail on sign-up; keep the suite offline.
vi.mock('~/lib/email', async (orig) => {
  const mod = (await orig()) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => {}) : v])
  )
})

const { auth } = await import('../../lib/auth')
const { decryptOAuthToken } = await import('better-auth/oauth2')

const baseURL = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')

/** Fake GitHub for better-auth's GitHub provider: the code exchange, the profile and the emails. */
function fakeGithubLogin(profile: { id: number; login: string; email: string }) {
  return mockGithubFetch({
    'POST /login/oauth/access_token': {
      body: { access_token: `ghu_${profile.id}`, token_type: 'bearer', scope: 'read:user,user:email' },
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

/** Starts "Sign in with GitHub" and comes back through better-auth's real OAuth callback. */
async function signInWithGithub() {
  const start = await auth.handler(
    new Request(`${baseURL}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseURL },
      body: JSON.stringify({ provider: 'github', callbackURL: '/dashboard' }),
    })
  )
  expect(start.status, await start.clone().text()).toBe(200)
  const { url } = (await start.json()) as { url: string }
  const authorize = new URL(url)
  const state = authorize.searchParams.get('state') ?? ''
  const callback = await auth.handler(
    new Request(`${baseURL}/api/auth/callback/github?code=from-github&state=${encodeURIComponent(state)}`, {
      headers: { cookie: cookiesOf(start) },
    })
  )
  return { authorize, callback }
}

describe('Sign in with GitHub on the App (real Postgres, fake GitHub)', () => {
  const githubId = randomInt(1e8, 2 ** 40)
  const existing = {
    id: `gh_login_existing_${randomUUID()}`,
    email: `gh-login-${randomUUID()}@example.com`,
  }
  const newcomerEmail = `gh-login-new-${randomUUID()}@example.com`
  const newcomerGithubId = githubId + 1
  const users = [existing.id]

  beforeAll(async () => {
    // A user who signed in with the old GitHub OAuth app: its account row holds a plaintext token.
    await db.insert(user).values({ id: existing.id, name: 'Old Octo', email: existing.email, emailVerified: true })
    await db.insert(account).values({
      id: randomUUID(),
      accountId: String(githubId),
      providerId: 'github',
      userId: existing.id,
      accessToken: 'gho_old_oauth_app_token',
      scope: 'read:user,user:email',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })

  afterAll(async () => {
    const created = await db.select({ id: user.id }).from(user).where(eq(user.email, newcomerEmail))
    users.push(...created.map((row) => row.id))
    await db.delete(user).where(inArray(user.id, users))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('signs in on the App’s OAuth client', async () => {
    fakeGithubLogin({ id: githubId, login: 'octo', email: existing.email })
    const { authorize } = await signInWithGithub()
    expect(authorize.searchParams.get('client_id')).toBe('Iv23liTEST')
  })

  it('an existing GitHub user of the old OAuth app signs in to the same Veerify user, even with a new email', async () => {
    const { calls } = fakeGithubLogin({ id: githubId, login: 'octo', email: `changed-${existing.email}` })
    const { callback } = await signInWithGithub()
    expect(callback.status).toBe(302)
    expect(new URL(callback.headers.get('location') ?? '', baseURL).pathname).toBe('/dashboard')
    // The code exchange used the App's client.
    expect(calls.find((call) => call.url.pathname === '/login/oauth/access_token')?.body).toMatchObject({
      client_id: 'Iv23liTEST',
    })

    const sessions = await db.select().from(session).where(eq(session.userId, existing.id))
    expect(sessions.length).toBeGreaterThan(0)
    expect(
      await db
        .select()
        .from(user)
        .where(eq(user.email, `changed-${existing.email}`))
    ).toHaveLength(0)

    // The App's token replaced the old one, stored encrypted; `user.githubId` follows the account.
    const [row] = await db.select().from(account).where(eq(account.userId, existing.id))
    expect(row.accountId).toBe(String(githubId))
    expect(row.accessToken).not.toContain('ghu_')
    expect(
      await decryptOAuthToken(
        row.accessToken!,
        (await auth.$context) as unknown as Parameters<typeof decryptOAuthToken>[1]
      )
    ).toBe(`ghu_${githubId}`)
    const [owner] = await db.select().from(user).where(eq(user.id, existing.id))
    expect(owner.githubId).toBe(String(githubId))
  })

  it('a signed-in browser cannot read or refresh its GitHub tokens over HTTP; server code still can', async () => {
    fakeGithubLogin({ id: githubId, login: 'octo', email: `changed-${existing.email}` })
    const { callback } = await signInWithGithub()
    const cookie = cookiesOf(callback)
    expect(cookie).toMatch(/session_token=[^;]/)

    for (const path of ['/api/auth/get-access-token', '/api/auth/refresh-token']) {
      const response = await auth.handler(
        new Request(`${baseURL}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseURL, cookie },
          body: JSON.stringify({ providerId: 'github' }),
        })
      )
      expect(response.status, path).toBe(404)
      const body = await response.text()
      expect(body).not.toContain('ghu_')
      expect(body).not.toMatch(/accessToken|refreshToken/)
    }

    // Server-side code (Stage 07) reads the decrypted token through auth.api, which the HTTP block does not affect.
    const token = await auth.api.getAccessToken({ body: { providerId: 'github', userId: existing.id } })
    expect(token.accessToken).toBe(`ghu_${githubId}`)
  })

  it('connecting GitHub from Settings links the account and stores the verified GitHub login', async () => {
    // A password user signs up and is signed in.
    const email = `gh-login-linker-${randomUUID()}@example.com`
    const signUp = await auth.handler(
      new Request(`${baseURL}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseURL },
        body: JSON.stringify({ name: 'Linker', email, password: 'a-long-password-123' }),
      })
    )
    expect(signUp.status, await signUp.clone().text()).toBe(200)
    const [linker] = await db.select().from(user).where(eq(user.email, email))
    users.push(linker.id)
    const sessionCookie = cookiesOf(signUp)

    // Connect GitHub (better-auth linkSocial), then GitHub comes back to the real callback.
    const linkedId = githubId + 4
    // A GitHub Enterprise-style API override pointing elsewhere: the github.com token must never be sent there.
    const enterpriseApi = 'https://ghe.example.invalid/api/v3'
    vi.stubEnv('GITHUB_API_URL', enterpriseApi)
    const { calls } = fakeGithubLogin({ id: linkedId, login: 'linked-octo', email: `other-${email}` })
    const start = await auth.handler(
      new Request(`${baseURL}/api/auth/link-social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseURL, cookie: sessionCookie },
        body: JSON.stringify({ provider: 'github', callbackURL: '/settings?tab=security' }),
      })
    )
    expect(start.status, await start.clone().text()).toBe(200)
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state') ?? ''
    const callback = await auth.handler(
      new Request(`${baseURL}/api/auth/callback/github?code=from-github&state=${encodeURIComponent(state)}`, {
        headers: { cookie: [sessionCookie, cookiesOf(start)].filter(Boolean).join('; ') },
      })
    )
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).not.toMatch(/error=/)

    const [row] = await db
      .select()
      .from(account)
      .where(eq(account.accountId, String(linkedId)))
    expect(row.userId).toBe(linker.id)
    const [after] = await db.select().from(user).where(eq(user.id, linker.id))
    expect(after).toMatchObject({ githubId: String(linkedId), githubLogin: 'linked-octo' })
    // The login came from the profile better-auth read on github.com in that callback; nothing went to the override.
    expect(calls.filter((call) => call.url.host === new URL(enterpriseApi).host)).toHaveLength(0)
    expect(calls.every((call) => ['github.com', 'api.github.com'].includes(call.url.host))).toBe(true)
    vi.stubEnv('GITHUB_API_URL', TEST_GITHUB_ENV.GITHUB_API_URL)
  })

  it('a matching verified email alone neither links a GitHub identity nor signs in', async () => {
    // Someone registered an account under the victim's email before the victim ever used GitHub sign-in.
    const victimEmail = `gh-login-victim-${randomUUID()}@example.com`
    const squatterId = `gh_login_squatter_${randomUUID()}`
    users.push(squatterId)
    await db.insert(user).values({ id: squatterId, name: 'Squatter', email: victimEmail, emailVerified: true })
    const victimGithubId = githubId + 2

    fakeGithubLogin({ id: victimGithubId, login: 'victim', email: victimEmail })
    const { callback } = await signInWithGithub()
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toMatch(/error=/)
    expect(
      await db
        .select()
        .from(account)
        .where(eq(account.accountId, String(victimGithubId)))
    ).toHaveLength(0)
    expect(await db.select().from(session).where(eq(session.userId, squatterId))).toHaveLength(0)
    expect(cookiesOf(callback)).not.toMatch(/session_token=[^;]/)
  })

  it('one GitHub identity belongs to one Veerify user, also when two sign-ins race', async () => {
    const racingId = githubId + 3
    const racingEmail = `gh-login-race-${randomUUID()}@example.com`
    const { calls } = fakeGithubLogin({ id: racingId, login: 'racer', email: racingEmail })
    const results = await Promise.all([signInWithGithub(), signInWithGithub()])
    expect(results.every(({ callback }) => callback.status === 302)).toBe(true)
    expect(
      await db
        .select()
        .from(account)
        .where(eq(account.accountId, String(racingId)))
    ).toHaveLength(1)
    const created = await db.select({ id: user.id }).from(user).where(eq(user.email, racingEmail))
    users.push(...created.map((row) => row.id))
    expect(calls.length).toBeGreaterThan(0)

    // The database refuses a second GitHub row for the same id, for any user; other providers are unaffected.
    const insertGithub = (userId: string) =>
      db.insert(account).values({
        id: randomUUID(),
        accountId: String(githubId),
        providerId: 'github',
        userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    await expect(insertGithub(created[0]?.id ?? existing.id)).rejects.toMatchObject({
      cause: { code: '23505' },
    })
  })

  it('the migration before the unique index stops with an explanation when duplicates exist', async () => {
    const check = readFileSync(
      new URL('../../server/database/migrations/0092_github_account_duplicates_check.sql', import.meta.url),
      'utf8'
    )
    // Inside a transaction that is rolled back: drop the index, create a duplicate, run the check.
    const outcome = await db
      .transaction(async (tx) => {
        await tx.execute(sql.raw('DROP INDEX "account_github_account_idx"'))
        await tx.execute(sql.raw('DROP INDEX "account_user_github_idx"'))
        await tx.insert(account).values({
          id: randomUUID(),
          accountId: String(githubId),
          providerId: 'github',
          userId: existing.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        await tx.execute(sql.raw(check))
        return 'passed'
      })
      .catch((error: unknown) => String((error as { cause?: { message?: string } })?.cause?.message ?? error))
    expect(outcome).toContain('Several account rows share one GitHub account')
    expect(
      (await db.execute(sql.raw(`select to_regclass('account_github_account_idx') as idx`))).rows[0]
    ).toMatchObject({ idx: 'account_github_account_idx' })
  })

  it('a new GitHub user gets a Veerify user with the GitHub id and login', async () => {
    fakeGithubLogin({ id: newcomerGithubId, login: 'new-octo', email: newcomerEmail })
    const { callback } = await signInWithGithub()
    expect(callback.status).toBe(302)
    const [created] = await db.select().from(user).where(eq(user.email, newcomerEmail))
    expect(created).toMatchObject({ githubId: String(newcomerGithubId), githubLogin: 'new-octo' })
    const [row] = await db.select().from(account).where(eq(account.userId, created.id))
    expect(row.accessToken).not.toContain('ghu_')
  })
})
