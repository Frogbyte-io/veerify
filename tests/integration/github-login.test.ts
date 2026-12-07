import { randomInt, randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { account, session, user } from '../../server/database/schema/auth'
import { mockGithubFetch, stubGithubEnv } from '../helpers/github-mock'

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
