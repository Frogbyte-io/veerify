import { randomInt, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { and, eq } from 'drizzle-orm'
import { account, user, verification } from '../../server/database/schema/auth'
import { db } from './helpers/db'
import { E2E_GITHUB, requireFakeGithubApp } from './helpers/github-app'
import { loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'

/**
 * Stage 06C: "Sign in with GitHub" on the fake GitHub App (login and signup, enabled and disabled), and Settings →
 * Security → Connected accounts (connect, disconnect). GitHub is never reached: better-auth sends the browser to
 * github.com's authorize page, which is intercepted here.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

test.describe.configure({ mode: 'serial' })
requireFakeGithubApp()

/** Answers every navigation to github.com with a stub page and records the URLs (never reaches GitHub). */
async function stubGithubCom(page: Page) {
  const urls: URL[] = []
  await page.route('https://github.com/**', async (route) => {
    urls.push(new URL(route.request().url()))
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>GitHub stub</h1>' })
  })
  return urls
}

/** Makes the pages believe the server has no GitHub App. */
async function githubUnavailable(page: Page) {
  await page.route('**/api/public/auth/providers', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { github: false } }),
    })
  )
}

let testUserId = ''

test.afterAll(async () => {
  if (testUserId) {
    await db.delete(account).where(and(eq(account.userId, testUserId), eq(account.providerId, 'github')))
  }
})

test('Continue with GitHub goes to GitHub’s authorize page with the App’s client', async ({ page }) => {
  test.slow()
  const github = await stubGithubCom(page)
  await page.goto('/login', { waitUntil: 'domcontentloaded' })
  const button = page.getByTestId('auth-github-button')
  await expect(button).toBeEnabled({ timeout: 90_000 })
  await expect(page.getByTestId('auth-github-unavailable')).toHaveCount(0)
  await button.click()
  await expect.poll(() => github.length, { timeout: 30_000 }).toBeGreaterThan(0)
  expect(github[0].origin + github[0].pathname).toBe('https://github.com/login/oauth/authorize')
  expect(github[0].searchParams.get('client_id')).toBe(E2E_GITHUB.clientId)
  expect(github[0].searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/callback\/github$/)
})

test('without the GitHub App, login and signup show the GitHub button disabled with a note', async ({ page }) => {
  await githubUnavailable(page)
  for (const path of ['/login', '/signup']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('auth-github-unavailable')).toHaveText(
      "GitHub sign-in isn't available on this server.",
      {
        timeout: 90_000,
      }
    )
    await expect(page.getByTestId('auth-github-button')).toBeDisabled()
  }
})

test('the GitHub button stays disabled when the server cannot say whether GitHub sign-in works', async ({ page }) => {
  await page.route('**/api/public/auth/providers', (route) => route.fulfill({ status: 500, body: 'down' }))
  await page.goto('/login', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('auth-github-unavailable')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByTestId('auth-github-button')).toBeDisabled()
})

test('Settings → Integrations connects and disconnects GitHub', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const [me] = await db.select({ id: user.id }).from(user).where(eq(user.email, TEST_EMAIL))
  testUserId = me.id
  await db.delete(account).where(and(eq(account.userId, testUserId), eq(account.providerId, 'github')))

  const github = await stubGithubCom(page)
  // Connected accounts live in Settings → Integrations; Security points there.
  await page.goto('/settings?tab=integrations', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('settings-connected-accounts')
  await expect(card.getByTestId('settings-github-status')).toHaveText('Not connected', { timeout: 90_000 })
  await card.getByTestId('settings-github-connect').click()
  await expect.poll(() => github.length, { timeout: 30_000 }).toBeGreaterThan(0)
  expect(github[0].searchParams.get('client_id')).toBe(E2E_GITHUB.clientId)
  // Arrived there: leaving while that navigation is still under way would interrupt the next one.
  await page.waitForURL('https://github.com/**', { waitUntil: 'domcontentloaded' })

  // As if GitHub came back: the account is linked (the OAuth callback itself is covered by integration tests).
  await db.insert(account).values({
    id: randomUUID(),
    accountId: String(randomInt(1e8, 2 ** 40)),
    providerId: 'github',
    userId: testUserId,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  // An older linking flow returns to Security with ?github=…: it lands on the card in Integrations.
  await page.goto('/settings?tab=security&github=linked', { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(/tab=integrations/, { timeout: 90_000 })
  await expect(card.getByTestId('settings-github-status')).toHaveText(/Connected/, { timeout: 90_000 })
  await card.getByTestId('settings-github-disconnect').click()
  await expect(card.getByTestId('settings-github-status')).toHaveText('Not connected')
  expect(
    await db
      .select()
      .from(account)
      .where(and(eq(account.userId, testUserId), eq(account.providerId, 'github')))
  ).toHaveLength(0)
})

test('without the GitHub App, Connect GitHub is disabled with a note', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await githubUnavailable(page)
  await page.goto('/settings#connected-accounts', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('settings-connected-accounts')
  await expect(card.getByTestId('settings-github-status')).toHaveText(
    "GitHub sign-in isn't available on this server.",
    {
      timeout: 90_000,
    }
  )
  await expect(card.getByTestId('settings-github-connect')).toBeDisabled()
})

test('Disconnect asks a GitHub-only user for a password first, then disconnects GitHub', async ({ page }) => {
  test.slow()
  // A user who signs in only with GitHub: signed up with a password to get a browser session, then the password
  // login is removed and a GitHub account linked, as for someone who signed up with GitHub.
  const email = `e2e-github-only-${randomUUID()}@example.com`
  const signUp = await page.request.post('/api/auth/sign-up/email', {
    headers: withOriginHeaders('/signup'),
    data: { name: 'GitHub Only', email, password: 'temporary-password-1' },
  })
  expect(signUp.ok(), await signUp.text()).toBe(true)
  const [solo] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
  await db.delete(account).where(and(eq(account.userId, solo.id), eq(account.providerId, 'credential')))
  await db.insert(account).values({
    id: randomUUID(),
    accountId: String(randomInt(1e8, 2 ** 40)),
    providerId: 'github',
    userId: solo.id,
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  try {
    await page.goto('/settings?tab=integrations', { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId('settings-connected-accounts')
    await expect(card.getByTestId('settings-github-status')).toHaveText(/Connected/, { timeout: 90_000 })
    await card.getByTestId('settings-github-disconnect').click()

    const dialog = page.getByTestId('settings-github-password-dialog')
    await expect(dialog).toContainText('GitHub is the only way you sign in')
    await expect(dialog.getByLabel('Email (you sign in with this)')).toHaveValue(email)
    await dialog.getByTestId('settings-github-password').fill('a-new-password-12')
    await dialog.getByTestId('settings-github-password-confirm').fill('a-new-password-12')
    await dialog.getByTestId('settings-github-password-submit').click()

    await expect(card.getByTestId('settings-github-status')).toHaveText('Not connected', { timeout: 30_000 })
    const methods = await db.select({ providerId: account.providerId }).from(account).where(eq(account.userId, solo.id))
    expect(methods.map((row) => row.providerId)).toEqual(['credential'])
    const signIn = await page.request.post('/api/auth/sign-in/email', {
      headers: withOriginHeaders('/login'),
      data: { email, password: 'a-new-password-12' },
    })
    expect(signIn.ok()).toBe(true)
  } finally {
    await db.delete(user).where(eq(user.id, solo.id))
  }
})

test('a GitHub account that belongs to another Veerify account: Settings explains it and Move starts GitHub', async ({
  page,
}) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const [me] = await db.select({ id: user.id }).from(user).where(eq(user.email, TEST_EMAIL))
  await db.delete(account).where(and(eq(account.userId, me.id), eq(account.providerId, 'github')))
  const github = await stubGithubCom(page)

  // Where better-auth sends the browser when Connect GitHub finds the account on another user.
  await page.goto('/settings?tab=integrations&github=link-failed&error=account_already_linked_to_different_user', {
    waitUntil: 'domcontentloaded',
  })
  const problem = page.getByTestId('settings-github-link-problem')
  await expect(problem).toContainText('That GitHub account signs in to another Veerify account', { timeout: 90_000 })
  await expect(page).not.toHaveURL(/error=/)

  await problem.getByTestId('settings-github-move').click()
  await expect.poll(() => github.length, { timeout: 30_000 }).toBeGreaterThan(0)
  expect(github[0].origin + github[0].pathname).toBe('https://github.com/login/oauth/authorize')
  expect(github[0].searchParams.get('client_id')).toBe(E2E_GITHUB.clientId)
  // The move request is tied to exactly this OAuth round trip.
  const state = github[0].searchParams.get('state') ?? ''
  const requests = await db
    .select({ value: verification.value })
    .from(verification)
    .where(eq(verification.identifier, `github-move:${state}`))
  expect(requests).toEqual([{ value: me.id }])
  await db.delete(verification).where(eq(verification.identifier, `github-move:${state}`))
})

test('a second GitHub account for one Veerify account is explained', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await page.goto('/settings?tab=integrations&github=link-failed&error=target_has_github', {
    waitUntil: 'domcontentloaded',
  })
  const problem = page.getByTestId('settings-github-link-problem')
  await expect(problem).toContainText('This account already has a GitHub account', { timeout: 90_000 })
  await expect(problem).toContainText('Disconnect the one it has first')
  await expect(problem.getByTestId('settings-github-move')).toHaveCount(0)
})

test('the password link from email sets a password on /reset-password', async ({ page }) => {
  const email = `e2e-reset-${randomUUID()}@example.com`
  const signUp = await page.request.post('/api/auth/sign-up/email', {
    headers: withOriginHeaders('/signup'),
    data: { name: 'Reset Me', email, password: 'temporary-password-1' },
  })
  expect(signUp.ok(), await signUp.text()).toBe(true)
  const [me] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
  try {
    // What the emailed link carries (better-auth's reset token), as if the user clicked it.
    const token = randomUUID().replace(/-/g, '')
    await db.insert(verification).values({
      id: randomUUID(),
      identifier: `reset-password:${token}`,
      value: me.id,
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await page.goto(`/reset-password?token=${token}`, { waitUntil: 'domcontentloaded' })
    const form = page.getByTestId('reset-password-form')
    await expect(form.getByRole('button', { name: 'Set password' })).toBeEnabled({ timeout: 90_000 })
    await form.getByLabel('New password', { exact: true }).fill('a-reset-password-12')
    await form.getByLabel('Confirm new password').fill('a-reset-password-12')
    await form.getByRole('button', { name: 'Set password' }).click()
    await expect(page.getByTestId('reset-password-done')).toBeVisible({ timeout: 30_000 })
    const signIn = await page.request.post('/api/auth/sign-in/email', {
      headers: withOriginHeaders('/login'),
      data: { email, password: 'a-reset-password-12' },
    })
    expect(signIn.ok()).toBe(true)

    // The same link again, or no token: a clear expired message with a way to get a new one.
    await page.goto(`/reset-password?token=${token}&error=INVALID_TOKEN`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('reset-password-invalid')).toBeVisible({ timeout: 30_000 })
  } finally {
    await db.delete(user).where(eq(user.id, me.id))
  }
})
