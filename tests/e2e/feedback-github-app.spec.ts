import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { feedback, githubIntegration, product, project } from '../../server/database/schema/feedback'
import {
  feedbackGithubIssue,
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
} from '../../server/database/schema/github'
import { taskFeedbackLink } from '../../server/database/schema/tasks'
import { db } from './helpers/db'
import {
  createFakeIssueStore,
  FAKE_GITHUB_WAIT_MS,
  requireFakeGithubApp,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Stage 07C2: feedback on the GitHub App. An admin picks "GitHub issue only" and a repository in Feedback settings →
 * GitHub; a new post creates an issue in the fake GitHub; closing it there (signed webhook) completes the post; with
 * "Task + GitHub issue" the list's action makes a Backlog task with an issue; moving the old (read-only) integration
 * shows the App settings it turned on. Screenshots go to E2E_SCREENSHOT_DIR.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG = `e2e-fb-gh-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/feedback` }
const store = createFakeIssueStore()
const deliveryIds: string[] = []

let fakeGithub: Server | null = null
let projectId = ''
let productId = ''
let connectionId = ''

test.describe.configure({ mode: 'serial' })
requireFakeGithubApp()

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SCREENSHOT_DIR
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false })
}

async function deliver(request: APIRequestContext, event: string, payload: Record<string, unknown>) {
  const body = JSON.stringify({ installation: { id: installationId }, ...payload })
  const deliveryId = randomUUID()
  deliveryIds.push(deliveryId)
  const response = await request.post('/api/github/app/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signGithubWebhook(body),
    },
    data: body,
  })
  expect(response.status(), await response.text()).toBe(200)
}

function issueTitled(title: string) {
  return [...(store.issues.get(repo.full_name.toLowerCase())?.values() ?? [])].find((item) => item.title === title)
}

test.beforeAll(async () => {
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  fakeGithub = await startFakeGithubApi({ [installationId]: [repo] }, store)
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
  }
})

async function setup(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { name: `E2E Feedback GitHub ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    const [row] = await db
      .select({ organizationId: project.organizationId })
      .from(project)
      .where(eq(project.id, projectId))
    const [main] = await db.select({ id: product.id }).from(product).where(eq(product.projectId, projectId))
    productId = main!.id
    const installationRowId = randomUUID()
    await db.insert(githubInstallation).values({
      id: installationRowId,
      organizationId: row!.organizationId,
      installationId,
      accountId: installationId,
      accountLogin: `acme-${RUN}`,
      accountType: 'Organization',
      repositorySelection: 'selected',
    })
    connectionId = randomUUID()
    await db.insert(githubRepoConnection).values({
      id: connectionId,
      projectId,
      installationRowId,
      repoId: repo.id,
      repoFullName: repo.full_name,
      isDefault: true,
      autoImport: false,
      repoVisibility: 'public',
    })
  }
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function postFeedback(page: Page, title: string) {
  const response = await page.request.post('/api/feedback', {
    data: { projectId, productId, title, body: 'Reported from the board' },
  })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data.id as string
}

test('"GitHub issue only": a new post gets an issue, and closing it completes the post', async ({ page }) => {
  test.slow()
  await setup(page)
  await page.goto('/feedback/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const section = page.getByTestId('feedback-github-app')
  await expect(section.getByTestId('feedback-github-mode')).toBeVisible({ timeout: 90_000 })
  await section.getByTestId('feedback-github-mode').selectOption('issue_only')
  await section.getByTestId('feedback-github-repo').selectOption(connectionId)
  await section.getByTestId('feedback-github-auto').click()
  await shot(page, '07c2-feedback-settings')
  await section.getByTestId('feedback-github-save').click()
  await expect(section.getByTestId('feedback-github-save')).toBeDisabled()

  const title = `Crash on export ${RUN}`
  const id = await postFeedback(page, title)
  await expect.poll(() => issueTitled(title)?.number ?? null, { timeout: 30_000 }).not.toBeNull()
  await expect
    .poll(
      async () => (await db.select().from(feedbackGithubIssue).where(eq(feedbackGithubIssue.feedbackId, id)))[0]?.state
    )
    .toBe('linked')
  await expect
    .poll(
      async () => (await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, id)))[0]?.status
    )
    .toBe('in_progress')
  expect(issueTitled(title)!.body).toContain('[View feedback on Veerify](')

  const issue = issueTitled(title)!
  issue.state = 'closed'
  issue.state_reason = 'completed'
  issue.updated_at = new Date(Date.now() + 60_000).toISOString()
  await deliver(page.request, 'issues', {
    action: 'closed',
    issue,
    repository: { id: repo.id, full_name: repo.full_name, visibility: 'public' },
    sender: { id: 1, login: 'someone' },
  })
  await expect
    .poll(
      async () => (await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, id)))[0]?.status
    )
    .toBe('completed')

  // The list shows the issue.
  await page.goto('/feedback', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('feedback-view-table').click({ timeout: 90_000 })
  await expect(page.getByRole('link', { name: `#${issue.number}` }).first()).toBeVisible({ timeout: 30_000 })
})

test('"Task + GitHub issue": the list action makes a Backlog task whose issue the worker creates', async ({ page }) => {
  test.slow()
  await setup(page)
  const saved = await page.request.put(`/api/projects/${SLUG}/feedback-github`, {
    data: { mode: 'task_and_issue', connectionId, autoCreate: false },
  })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  const title = `Add dark mode ${RUN}`
  const id = await postFeedback(page, title)
  await page.goto('/feedback', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('feedback-view-table').click({ timeout: 90_000 })
  const action = page.getByTestId(`feedback-table-create-issue-${id}`)
  await expect(action).toHaveText(/Create task \+ issue/, { timeout: 90_000 })
  await action.scrollIntoViewIfNeeded()
  await shot(page, '07c2-feedback-create-task-issue')
  await action.click()
  await expect(page.getByTestId(`feedback-table-issue-pending-${id}`)).toBeVisible()
  await expect.poll(() => issueTitled(title)?.number ?? null, { timeout: 30_000 }).not.toBeNull()
  const links = await db.select().from(taskFeedbackLink).where(eq(taskFeedbackLink.feedbackId, id))
  expect(links).toHaveLength(1)
  await expect
    .poll(
      async () => (await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, id)))[0]?.status
    )
    .toBe('in_progress')
})

test('the detail page renders the description as markdown and files the post on GitHub', async ({ page }) => {
  test.slow()
  await setup(page)
  const saved = await page.request.put(`/api/projects/${SLUG}/feedback-github`, {
    data: { mode: 'issue_only', connectionId, autoCreate: false },
  })
  expect(saved.ok(), await saved.text()).toBeTruthy()
  const title = `Detail filing ${RUN}`
  const response = await page.request.post('/api/feedback', {
    data: {
      projectId,
      productId,
      title,
      body: 'Steps:\n\n1. Open **Export**\n2. Press `Save`\n\nSeen on desktop\nand on the phone\n\n<script>alert(1)</script>',
    },
  })
  expect(response.status(), await response.text()).toBe(201)
  const id = (await response.json()).data.id as string

  await page.goto(`/feedback/${id}`, { waitUntil: 'domcontentloaded' })
  const body = page.getByTestId('feedback-detail-body')
  await expect(body.locator('ol li')).toHaveCount(2, { timeout: 90_000 })
  await expect(body.locator('strong')).toHaveText('Export')
  await expect(body.locator('code')).toHaveText('Save')
  await expect(body.locator('script')).toHaveCount(0)
  // Plain-text line breaks stay
  await expect(body.locator('p', { hasText: 'Seen on desktop' }).locator('br')).toHaveCount(1)

  const github = page.getByTestId('feedback-detail-github')
  await github.getByTestId('feedback-detail-github-create').click()
  await expect.poll(() => issueTitled(title)?.number ?? null, { timeout: 30_000 }).not.toBeNull()
  // The page checks while the issue is on its way, then shows its link.
  await expect(github.getByTestId('feedback-detail-github-issue')).toHaveText(`#${issueTitled(title)!.number}`, {
    timeout: 30_000,
  })
  // Linking the issue moved the post to In Progress; the page shows that without a reload
  await expect(page.getByTestId('feedback-detail-status-select')).toHaveValue('in_progress')

  // On a phone the description and the issue link fit without sideways scrolling
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(body.locator('ol li')).toHaveCount(2, { timeout: 30_000 })
  await expect(github.getByTestId('feedback-detail-github-issue')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('an app section that fails to reload after a move drops its guidance until Try again loads it', async ({
  page,
}) => {
  test.slow()
  await setup(page)
  const [owner, name] = repo.full_name.split('/')
  const legacyId = randomUUID()
  await db.insert(githubIntegration).values({
    id: legacyId,
    projectId,
    owner: owner!,
    repo: name!,
    accessToken: 'e2e-old-token',
    syncEnabled: true,
  })
  const settingsUrl = `**/api/projects/${SLUG}/feedback-github`
  const migrateUrl = `**/api/projects/${SLUG}/feedback-github/migrate`
  const legacyUrl = `**/api/projects/${SLUG}/github`
  const heldLegacy: Route[] = []
  try {
    await page.goto('/feedback/settings?tab=github', { waitUntil: 'domcontentloaded' })
    const section = page.getByTestId('feedback-github-app')
    const legacy = page.getByTestId('feedback-github-legacy')
    // Loaded: the move and the App guidance show.
    await expect(page.getByTestId('feedback-github-migrate')).toBeVisible({ timeout: 90_000 })
    await expect(legacy).toContainText('GitHub app above')

    // The move answers "moved", the old section's refresh is still on its way (held, so the section stays), and the
    // App section's reload fails.
    await page.route(legacyUrl, (route) => {
      if (route.request().method() === 'GET') heldLegacy.push(route)
      else return route.continue()
    })
    await page.route(migrateUrl, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { status: 'migrated', linked: 0, missing: 0 } }),
      })
    )
    await page.route(settingsUrl, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 500, body: '{}' }) : route.continue()
    )
    await page.getByTestId('feedback-github-migrate').click()
    await expect(section.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('feedback-github-legacy-repo')).toHaveText(repo.full_name)
    // What the App section said before may be stale: no move and no App guidance until it loads again.
    await expect(page.getByTestId('feedback-github-migrate')).toHaveCount(0)
    await expect(page.getByTestId('feedback-github-legacy-setup-app')).toHaveCount(0)
    await expect(legacy).not.toContainText('GitHub app above')
    await shot(page, '07c2-feedback-app-failed')

    await page.unroute(settingsUrl)
    await section.getByRole('button', { name: 'Try again' }).click()
    await expect(section.getByTestId('feedback-github-mode')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('feedback-github-migrate')).toBeVisible()
    await expect(legacy).toContainText('GitHub app above')
  } finally {
    await page.unroute(legacyUrl).catch(() => {})
    for (const route of heldLegacy) await route.continue().catch(() => {})
    await page.unroute(settingsUrl).catch(() => {})
    await page.unroute(migrateUrl).catch(() => {})
    await db.delete(githubIntegration).where(eq(githubIntegration.id, legacyId))
  }
})

test('moving the old integration shows the app settings it turned on without a reload', async ({ page }) => {
  test.slow()
  await setup(page)
  const off = await page.request.put(`/api/projects/${SLUG}/feedback-github`, { data: { mode: 'off' } })
  expect(off.ok(), await off.text()).toBeTruthy()
  const [owner, name] = repo.full_name.split('/')
  await db.insert(githubIntegration).values({
    id: randomUUID(),
    projectId,
    owner: owner!,
    repo: name!,
    accessToken: 'e2e-old-token',
    autoCreateIssues: true,
    syncEnabled: true,
  })
  await page.goto('/feedback/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const section = page.getByTestId('feedback-github-app')
  await expect(section.getByTestId('feedback-github-mode')).toHaveValue('off', { timeout: 90_000 })
  await page.getByTestId('feedback-github-migrate').click()
  await expect(section.getByTestId('feedback-github-mode')).toHaveValue('issue_only', { timeout: 30_000 })
  await expect(page.getByTestId('feedback-github-legacy')).toBeHidden()
  await shot(page, '07c2-feedback-moved')
})
