import { createHmac, randomInt, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { githubInstallation, githubWebhookDelivery } from '../../server/database/schema/github'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { db } from './helpers/db'
import { requireFakeGithubApp, E2E_GITHUB } from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * Stage 06A: Workspace settings → GitHub (installations, Connect, Disconnect, the install outcome), the status line in
 * Tasks settings, and the App endpoints. GitHub itself is never reached: the server runs a throwaway App from playwright.config.ts, its web host is
 * intercepted, and installations are seeded in the database.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
// playwright.config.ts always runs this throwaway App; a caller's own GITHUB_APP_* env is never used.
const WEBHOOK_SECRET = E2E_GITHUB.webhookSecret

const RUN = Date.now()
const SLUG = `e2e-tasks-github-${RUN}`
const ACCOUNT = `e2e-acme-${RUN}`

let projectId = ''
let organizationId = ''
let member: WorkspaceMemberFixture | null = null
const installationIds = [randomInt(1e12, 2 ** 47), randomInt(1e12, 2 ** 47), randomInt(1e12, 2 ** 47)]
const deliveryIds: string[] = []

test.describe.configure({ mode: 'serial' })
// Before anything else, and for filtered runs too: the server must be this run's, with the fake App.
requireFakeGithubApp()

async function login(page: Page, credentials = { email: TEST_EMAIL, password: TEST_PASSWORD }) {
  await loginViaProgrammaticPage(page, credentials)
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function seedInstallation(installationId: number, accountLogin: string) {
  await db.insert(githubInstallation).values({
    id: randomUUID(),
    organizationId,
    installationId,
    accountId: installationId + 1,
    accountLogin,
    accountType: 'Organization',
    repositorySelection: 'selected',
  })
}

/** Answers every navigation to the fake App's GitHub web host with a stub page and records the URLs. */
async function stubGithub(page: Page) {
  const urls: URL[] = []
  await page.route(`${E2E_GITHUB.webUrl}/**`, async (route) => {
    urls.push(new URL(route.request().url()))
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>GitHub stub</h1>' })
  })
  return urls
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await db.delete(githubInstallation).where(inArray(githubInstallation.installationId, installationIds))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
    if (member) await cleanupWorkspaceMember(member)
  }
})

test('an admin sees the workspace’s GitHub installations and disconnects one', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Tasks GitHub ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const [row] = await db
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
  organizationId = row.organizationId
  await seedInstallation(installationIds[0], ACCOUNT)
  await login(page)

  // Tasks settings only shows the status and links to Workspace settings → GitHub.
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  // Other GitHub specs may have their own installation in the seeded workspace at the same time (two workers): only
  // this spec's account is checked, wherever it is in the list.
  await expect(page.getByTestId('task-github-status-text')).toContainText('GitHub connected:', { timeout: 90_000 })
  await expect(page.getByTestId('task-github-status-text')).toContainText(ACCOUNT)
  // The card lists the workspace it shows (by id), not whatever the session's active workspace is.
  const listRequest = page.waitForRequest((request) => request.url().includes('/api/workspace/github?'))
  await page.getByTestId('task-github-manage').click()
  await expect(page).toHaveURL(/\/workspace\?tab=github/)
  expect(new URL((await listRequest).url()).searchParams.get('organizationId')).toBe(organizationId)

  const card = page.getByTestId('workspace-github-card')
  const item = card.getByTestId(`workspace-github-installation-${ACCOUNT}`)
  await expect(item).toBeVisible({ timeout: 90_000 })
  await expect(item).toContainText('Selected repositories')
  await expect(item.getByRole('link', { name: 'On GitHub' })).toHaveAttribute(
    'href',
    `${E2E_GITHUB.webUrl}/organizations/${ACCOUNT}/settings/installations/${installationIds[0]}`
  )
  await expect(card.getByTestId('workspace-github-connect')).toBeEnabled()

  // Disconnect only removes a row of the named workspace: another workspace's installation is 404 and stays.
  const foreignOrgId = `e2e-gh-foreign-${RUN}`
  const foreignRowId = randomUUID()
  await db.insert(organization).values({ id: foreignOrgId, name: 'E2E foreign', slug: foreignOrgId })
  try {
    await db.insert(githubInstallation).values({
      id: foreignRowId,
      organizationId: foreignOrgId,
      installationId: installationIds[2],
      accountId: 1,
      accountLogin: `${ACCOUNT}-foreign`,
      accountType: 'User',
      repositorySelection: 'all',
    })
    const foreign = await page.request.delete(
      `/api/workspace/github/installations/${foreignRowId}?organizationId=${encodeURIComponent(organizationId)}`
    )
    expect(foreign.status()).toBe(404)
    expect(await db.select().from(githubInstallation).where(eq(githubInstallation.id, foreignRowId))).toHaveLength(1)
    // Naming the other workspace instead: the caller does not administer it.
    const notAdmin = await page.request.delete(
      `/api/workspace/github/installations/${foreignRowId}?organizationId=${encodeURIComponent(foreignOrgId)}`
    )
    expect(notAdmin.status()).toBe(403)
  } finally {
    await db.delete(organization).where(eq(organization.id, foreignOrgId))
  }

  const disconnectRequest = page.waitForRequest((request) => request.method() === 'DELETE')
  await card.getByTestId(`workspace-github-disconnect-${ACCOUNT}`).click()
  await page.getByTestId('workspace-github-disconnect-confirm').click()
  expect(new URL((await disconnectRequest).url()).searchParams.get('organizationId')).toBe(organizationId)
  await expect(item).toHaveCount(0)
  expect(
    await db.select().from(githubInstallation).where(eq(githubInstallation.installationId, installationIds[0]))
  ).toHaveLength(0)
})

test('Connect GitHub goes to the App’s install page and the Setup URL continues to GitHub’s OAuth check', async ({
  page,
}) => {
  test.skip(!projectId, 'Needs the project from the first test')
  await login(page)
  const github = await stubGithub(page)
  await page.goto('/workspace?tab=github', { waitUntil: 'domcontentloaded' })
  const connectRequest = page.waitForRequest('**/api/workspace/github/install')
  await page.getByTestId('workspace-github-connect').click({ timeout: 90_000 })
  // Connect names the workspace the page shows; the signed state is bound to it.
  expect((await connectRequest).postDataJSON()).toEqual({ organizationId })
  await expect.poll(() => github.length).toBeGreaterThan(0)
  expect(github[0].origin + github[0].pathname).toBe(`${E2E_GITHUB.webUrl}/apps/${E2E_GITHUB.slug}/installations/new`)
  const nonce = github[0].searchParams.get('state')
  expect(nonce).toBeTruthy()
  const cookie = (await page.context().cookies()).find((c) => c.name === 'veerify_github_install')
  expect(cookie).toMatchObject({ httpOnly: true, path: '/api/github/app' })
  const bound = JSON.parse(Buffer.from(cookie!.value.split('.')[0], 'base64url').toString('utf8'))
  expect(bound).toMatchObject({ organizationId, nonce })

  // GitHub sends the browser to the Setup URL; Veerify continues to OAuth with its own state. The redirects are
  // read without following them (route interception does not cover redirect hops), with the browser's cookies.
  const setup = await page.request.get(
    `/api/github/app/setup?installation_id=${installationIds[1]}&setup_action=install&state=${nonce}`,
    { maxRedirects: 0 }
  )
  expect(setup.status()).toBe(302)
  const authorize = new URL(setup.headers().location)
  expect(authorize.origin + authorize.pathname).toBe(`${E2E_GITHUB.webUrl}/login/oauth/authorize`)
  expect(authorize.searchParams.get('client_id')).toBe(E2E_GITHUB.clientId)
  expect(authorize.searchParams.get('state')).toBe(nonce)
  expect(authorize.searchParams.get('redirect_uri')).toMatch(/\/api\/github\/app\/authorize$/)

  // A Setup redirect without the flow's state (a forged cross-site navigation swapping in another installation)
  // never continues by itself: it goes to Veerify's confirmation page, and the OAuth callback links nothing.
  const forged = await page.request.get(`/api/github/app/setup?installation_id=666&setup_action=update`, {
    maxRedirects: 0,
  })
  expect(forged.status()).toBe(302)
  expect(forged.headers().location).toBe('/workspace/github-confirm')
  // A confirmation tab with a stale flow id is refused with 409 and leaves the flow's cookie as it is.
  const flowCookie = async () =>
    (await page.context().cookies()).find((c) => c.name === 'veerify_github_install')?.value
  const beforeStale = await flowCookie()
  const stale = await page.request.post('/api/github/app/confirm', { data: { flowId: 'from-an-old-tab' } })
  expect(stale.status()).toBe(409)
  expect(await flowCookie()).toBe(beforeStale)
  const callback = await page.request.get(`/api/github/app/authorize?code=from-github&state=${nonce}`, {
    maxRedirects: 0,
  })
  expect(callback.status()).toBe(302)
  expect(callback.headers().location).toBe('/workspace?tab=github&github=expired')
  await page.goto(callback.headers().location, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(/\/workspace\?tab=github$/)
  await expect(page.getByText('Connecting GitHub took too long or was started in another browser')).toBeVisible()
  expect(
    await db.select().from(githubInstallation).where(eq(githubInstallation.installationId, installationIds[1]))
  ).toHaveLength(0)
  expect((await page.context().cookies()).find((c) => c.name === 'veerify_github_install')).toBeUndefined()
})

test('a workspace member sees the GitHub status in Tasks settings but cannot manage installations', async ({
  browser,
}) => {
  test.skip(!projectId, 'Needs the project from the first test')
  await seedInstallation(installationIds[1], `${ACCOUNT}-two`)
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    member = await createWorkspaceMember(page.request)
    await login(page, { email: member.email, password: member.password })
    const install = await page.request.post('/api/workspace/github/install', { data: { organizationId } })
    expect(install.status()).toBe(403)
    const list = await page.request.get(`/api/workspace/github?organizationId=${encodeURIComponent(organizationId)}`)
    expect(list.status()).toBe(403)

    await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-github-status-text')).toContainText(`${ACCOUNT}-two`, { timeout: 90_000 })

    await page.goto('/workspace', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('workspace-tab-general')).toBeVisible({ timeout: 90_000 })
    await expect(page.getByTestId('workspace-tab-github')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('the webhook route checks signatures and acknowledges deliveries', async ({ request }) => {
  const body = JSON.stringify({ zen: 'Design for failure.', hook_id: 1 })
  const sign = (text: string) => `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(text).digest('hex')}`
  const post = (event: string, signature: string | null, data = body) => {
    const deliveryId = randomUUID()
    deliveryIds.push(deliveryId)
    return request.post('/api/github/app/webhook', {
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': deliveryId,
        ...(signature ? { 'x-hub-signature-256': signature } : {}),
      },
      data,
    })
  }

  expect((await post('ping', null)).status()).toBe(401)
  expect((await post('ping', sign(`${body} `))).status()).toBe(401)
  const ping = await post('ping', sign(body))
  expect(ping.status(), await ping.text()).toBe(200)
  expect((await ping.json()).data.result).toBe('processed')
  // Issues are handled since Stage 07 (this one names no installation Veerify knows, so it changes nothing).
  const issue = await post('issues', sign(body))
  expect(issue.status(), await issue.text()).toBe(200)
  expect((await issue.json()).data.result).toBe('processed')
  // An event Veerify does not handle is acknowledged and not stored.
  const ignored = await post('push', sign(body))
  expect(ignored.status()).toBe(202)
  expect((await ignored.json()).data.result).toBe('ignored')
})
