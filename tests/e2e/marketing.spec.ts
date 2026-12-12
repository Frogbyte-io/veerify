import { expect, test, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'

/**
 * Marketing Hub smoke coverage. Everything is seeded through the API and no
 * test reaches an external network (no audits, provider calls or polling).
 * The tests share one project and run serially: the first creates it, makes it
 * the active project and switches the Marketing tool on. The seed user must be
 * an owner/admin of the workspace (creating a project needs that).
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const ORG_SLUG = process.env.E2E_ORG_SLUG || process.env.E2E_ORG_SLUG || 'preview-org'
const PORT = process.env.PLAYWRIGHT_PORT || 4173

const RUN = Date.now()
const PROJECT_SLUG = `e2e-marketing-${RUN}`

let projectId = ''

test.describe.configure({ mode: 'serial' })

async function login(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

test('marketing is gated by the project tool switch', async ({ page }) => {
  await login(page)

  const createResponse = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Marketing ${RUN}`, slug: PROJECT_SLUG },
  })
  expect(createResponse.status()).toBe(201)
  projectId = (await createResponse.json()).data.project.id as string
  expect(projectId).toBeTruthy()

  const activate = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(activate.ok(), await activate.text()).toBeTruthy()

  const off = await page.request.put(`/api/projects/${PROJECT_SLUG}`, {
    data: { settings: { marketingEnabled: false, changelogEnabled: true } },
  })
  expect(off.ok(), await off.text()).toBeTruthy()

  await page.goto('/marketing', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-disabled')).toBeVisible({ timeout: 30_000 })
  // The sidebar is client-only: wait for it to mount before asserting the group is absent.
  await expect(page.getByTestId('app-sidebar')).toBeVisible()
  await expect(page.getByTestId('sidebar-marketing-group')).toHaveCount(0)

  const on = await page.request.put(`/api/projects/${PROJECT_SLUG}`, {
    data: { settings: { marketingEnabled: true, changelogEnabled: true } },
  })
  expect(on.ok(), await on.text()).toBeTruthy()

  await page.goto('/marketing', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-setup')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('sidebar-marketing-group')).toBeVisible()
  await expect(page.getByTestId('marketing-disabled')).toHaveCount(0)
})

test('marketing settings persist the site, brand term and competitor', async ({ page }) => {
  await login(page)
  const origin = `e2e-${RUN}.example.com`
  const brand = `Brand ${RUN}`
  const competitor = `Rival ${RUN}`
  const competitorDomain = `rival-${RUN}.example.com`

  await page.goto(`/marketing/settings`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-settings-site')).toBeVisible({ timeout: 30_000 })

  await page.getByTestId('marketing-site-origin').fill(origin)
  await page.getByRole('button', { name: 'Add site' }).click()

  const verification = page.getByTestId('marketing-site-verification')
  await expect(verification).toBeVisible()
  await expect(page.getByTestId('marketing-site-unverified')).toBeVisible()
  await expect(verification).toContainText('TXT record')
  await verification.getByRole('button', { name: 'Meta tag' }).click()
  await expect(verification).toContainText('<head>')
  await verification.getByRole('button', { name: 'File' }).click()
  await expect(verification).toContainText('File content')

  // Search terms have their own tab.
  await page.getByTestId('marketing-settings-tab-terms').click()
  await expect(page).toHaveURL(/tab=terms/)
  await page.getByTestId('marketing-terms-add-brand').click()
  await page.locator('#new-label-brand').fill(brand)
  await page.getByTestId('marketing-terms-brand').getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByTestId('marketing-terms-brand')).toContainText(brand)

  await page.getByTestId('marketing-terms-add-competitor').click()
  await page.locator('#new-label-competitor').fill(competitor)
  await page.locator('#new-domain-competitor').fill(competitorDomain)
  await page.getByTestId('marketing-terms-competitor').getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByTestId('marketing-terms-competitor')).toContainText(competitor)

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-site-origin')).toHaveValue(new RegExp(origin), { timeout: 30_000 })
  await expect(page.getByTestId('marketing-terms-brand')).toContainText(brand)
  await expect(page.getByTestId('marketing-terms-competitor')).toContainText(competitor)
  await expect(page.getByTestId('marketing-terms-competitor')).toContainText(competitorDomain)
})

test('launch kit status updates progress and the overview card', async ({ page }) => {
  await login(page)

  await page.goto(`/marketing/launch`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('launch-progress-summary')).toContainText(/^\s*0 of \d+ done/, { timeout: 30_000 })

  await page.getByTestId('launch-status-product-hunt').click()
  await page.getByRole('menuitem', { name: 'Live' }).click()

  await expect(page.getByTestId('launch-status-product-hunt')).toContainText('Live')
  await expect(page.getByTestId('launch-progress-summary')).toContainText(/^\s*1 of \d+ done/)
  await expect(page.getByTestId('launch-count-live')).toContainText('1')

  await page.goto(`/marketing`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-card-launch-kit')).toContainText(/1\s*\/\s*\d+\s*live/, {
    timeout: 30_000,
  })
})

test('published changelog entry appears on the public page and RSS feed', async ({ page }) => {
  await login(page)
  const title = `E2E marketing release ${RUN}`

  const createResponse = await page.request.post(`/api/changelog/projects/${projectId}/entries`, {
    data: { title, summary: 'Shipped for the marketing e2e', body: 'Details of the release.', labels: ['new'] },
  })
  expect(createResponse.ok()).toBeTruthy()
  const entry = (await createResponse.json()).data as { id: string; slug: string }

  const publishResponse = await page.request.post(`/api/changelog/projects/${projectId}/entries/${entry.id}/publish`)
  expect(publishResponse.ok()).toBeTruthy()

  // Public pages are served from the workspace subdomain: {org}.localhost:{port}/{project}/changelog
  await page.goto(`http://${ORG_SLUG}.localhost:${PORT}/${PROJECT_SLUG}/changelog`, {
    waitUntil: 'domcontentloaded',
  })
  const publicEntry = page.getByTestId(`public-changelog-entry-${entry.slug}`)
  await expect(publicEntry).toBeVisible({ timeout: 30_000 })
  await expect(publicEntry).toContainText(title)

  const rss = await page.request.get(`/api/public/o/${ORG_SLUG}/${PROJECT_SLUG}/changelog.rss`)
  expect(rss.status()).toBe(200)
  expect(rss.headers()['content-type']).toContain('application/rss+xml')
  expect(await rss.text()).toContain(title)
})

test('provider API keys are managed in workspace settings, not in marketing settings', async ({ page }) => {
  await login(page)

  await page.goto(`/marketing/settings`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('marketing-settings-site')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('workspace-settings-keys')).toHaveCount(0)
  await expect(page.locator('[data-testid^="marketing-key-"]')).toHaveCount(0)

  await page.goto(`/workspace#keys`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('workspace-settings-keys')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-testid^="marketing-key-"]').first()).toBeVisible()
})
