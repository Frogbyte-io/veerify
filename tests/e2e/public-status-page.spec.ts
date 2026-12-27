import { expect, test } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { statusIncident, statusMonitor } from '../../server/database/schema/status'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { deleteProjectViaApi } from './helpers/projects'

/** Status settings → Status page, and the page visitors get. Set STATUS_E2E_SHOTS to a directory for screenshots. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const SHOTS = process.env.STATUS_E2E_SHOTS || ''
const PORT = process.env.PLAYWRIGHT_PORT || '4173'

test('an admin publishes a monitor and visitors see its state, not its internals', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const run = Date.now()
  const slug = `e2e-public-status-${run}`
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['statusEnabled'], name: `E2E Public Status ${run}`, slug, isPublic: false },
  })
  expect(created.status()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  const visitor = await browser.newContext()
  try {
    await page.request.post('/api/projects/active', { data: { projectId } })
    const addMonitor = async (name: string) => {
      const response = await page.request.post(`/api/status/projects/${projectId}/monitors`, {
        data: { name, type: 'heartbeat', intervalSeconds: 86400 },
      })
      expect(response.status()).toBe(201)
      return (await response.json()).data.id as string
    }
    const monitorId = await addMonitor('internal-backup-host-01')
    await addMonitor('internal-only')

    // The API refuses to publish without a public name
    const nameless = await page.request.patch(`/api/status/projects/${projectId}/monitors/${monitorId}`, {
      data: { publicVisible: true },
    })
    expect(nameless.status()).toBe(400)

    await page.goto('/dashboard/status/settings?tab=page', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('status-page-private')).toBeVisible({ timeout: 30_000 })
    const row = page.getByTestId(`status-page-monitor-${monitorId}`)
    await row.getByTestId('status-page-name').fill('Backups')
    await row.getByTestId('status-page-toggle').click()
    await expect(row.getByTestId('status-page-toggle')).toHaveAttribute('data-state', 'checked')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-page-settings-private.png`, fullPage: true })

    // Published, but the project is private: nothing for visitors yet
    const active = (await (await page.request.get('/api/projects/active')).json()).data
    const org = active.organization.slug as string
    const api = `/api/public/o/${org}/${slug}/status`
    expect((await visitor.request.get(api)).status()).toBe(403)

    // A Status-only project can be made public
    await page.goto('/project/settings?tab=general', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('project-visibility-no-public-tools')).toHaveCount(0)
    const publish = await page.request.patch(`/api/projects/${slug}/tools`, { data: { isPublic: true } })
    expect(publish.ok(), await publish.text()).toBeTruthy()

    await db.update(statusMonitor).set({ status: 'up' }).where(eq(statusMonitor.id, monitorId))
    await db.insert(statusIncident).values({
      id: `e2e_inc_${run}`,
      projectId,
      monitorId,
      startedAt: new Date(run - 3 * 3_600_000),
      resolvedAt: new Date(run - 2 * 3_600_000),
      resolution: 'recovered',
      cause: 'No ping from internal-backup-host-01',
    })

    const response = await visitor.request.get(api)
    expect(response.ok(), await response.text()).toBeTruthy()
    expect(response.headers()['access-control-allow-origin']).toBe('*')
    expect(await response.text()).not.toContain('internal')
    const badge = await visitor.request.get(`${api}/badge.svg`)
    expect(badge.headers()['content-type']).toContain('image/svg+xml')
    expect(await badge.text()).toContain('<svg')

    // The site's root has nothing else to show, so it opens the status page
    const site = `http://${org}.localhost:${PORT}/${slug}`
    const publicPage = await visitor.newPage()
    await publicPage.goto(site, { waitUntil: 'domcontentloaded' })
    await expect(publicPage).toHaveURL(`${site}/status`, { timeout: 30_000 })
    await expect(publicPage.getByTestId('public-tab-status')).toBeVisible()
    await expect(publicPage.getByTestId('public-status-overall')).toHaveAttribute('data-state', 'operational')
    const components = publicPage.getByTestId('public-status-component')
    await expect(components).toHaveCount(1)
    await expect(components).toContainText('Backups')
    await expect(publicPage.getByTestId('public-status-incident')).toContainText('resolved after 1 h')
    await expect(publicPage.locator('body')).not.toContainText('internal-')
    if (SHOTS) {
      await publicPage.screenshot({ path: `${SHOTS}/status-page-public.png`, fullPage: true })
      await publicPage.setViewportSize({ width: 390, height: 844 })
      await publicPage.screenshot({ path: `${SHOTS}/status-page-public-phone.png`, fullPage: true })
    }

    // With every public tool on, the tabs still fit a phone
    const tools = await page.request.patch(`/api/projects/${slug}/tools`, {
      data: { tools: { feedbackEnabled: true, roadmapEnabled: true, changelogEnabled: true } },
    })
    expect(tools.ok(), await tools.text()).toBeTruthy()
    await publicPage.setViewportSize({ width: 390, height: 844 })
    await publicPage.goto(`${site}/status`, { waitUntil: 'domcontentloaded' })
    await expect(publicPage.getByTestId('public-tab-changelog')).toBeVisible({ timeout: 30_000 })
    await expect(publicPage.getByTestId('public-tab-status')).toBeInViewport({ ratio: 1 })
    expect(await publicPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    if (SHOTS) await publicPage.screenshot({ path: `${SHOTS}/status-page-phone-all-tabs.png` })

    // Fetched by the browser, which resolves `*.localhost` on every machine
    const markdown = await publicPage.evaluate(async (url) => (await fetch(url)).text(), `${site}/status.md`)
    expect(markdown).toContain('**Backups**: Operational')

    // Settings now offer the page and the badge; switching the monitor off takes the page down at once
    await page.goto('/dashboard/status/settings?tab=page', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('status-page-open')).toHaveAttribute('href', `${site}/status`, { timeout: 30_000 })
    await expect(page.getByTestId('status-page-badge')).toBeVisible()
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-page-settings.png`, fullPage: true })
    await row.getByTestId('status-page-toggle').click()
    await expect(row.getByTestId('status-page-toggle')).toHaveAttribute('data-state', 'unchecked')
    expect((await visitor.request.get(api)).status()).toBe(404)
  } finally {
    await visitor.close()
    await deleteProjectViaApi(page.request, slug).catch(() => undefined)
  }
})

test('the status page opens at the root of its own domain', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const run = Date.now()
  const slug = `e2e-status-domain-${run}`
  // Localhost names need no DNS: they are connected as soon as they are saved
  const domain = `status.e2e-${run}.localhost`
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['statusEnabled', 'roadmapEnabled'], name: `E2E Status Domain ${run}`, slug, isPublic: true },
  })
  expect(created.status()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  const visitor = await browser.newContext()
  try {
    await page.request.post('/api/projects/active', { data: { projectId } })
    const monitor = await page.request.post(`/api/status/projects/${projectId}/monitors`, {
      data: { name: 'internal', type: 'heartbeat', intervalSeconds: 86400, publicVisible: true, publicName: 'Backups' },
    })
    expect(monitor.status(), await monitor.text()).toBe(201)
    const org = (await (await page.request.get('/api/projects/active')).json()).data.organization.slug as string
    const site = `http://${org}.localhost:${PORT}/${slug}`
    const own = `http://${domain}:${PORT}`

    await page.goto('/dashboard/status/settings?tab=page', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('status-page-open')).toHaveAttribute('href', `${site}/status`, { timeout: 30_000 })
    await page.getByTestId('status-domain-input').fill(domain)
    await page.getByTestId('status-domain-save').click()
    await expect(page.getByTestId('status-domain-state')).toHaveAttribute('data-state', 'active')
    await expect(page.getByTestId('status-page-open')).toHaveAttribute('href', own)
    await expect(page.getByTestId('status-page-badge-snippet')).toContainText(`<a href="${own}">`)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/status-domain-settings.png`, fullPage: true })

    // It cannot become the public site's domain as well
    const taken = await page.request.put(`/api/projects/${slug}`, { data: { customDomain: domain } })
    expect(taken.status()).toBe(409)

    const publicPage = await visitor.newPage()
    const html = await (await publicPage.goto(own, { waitUntil: 'domcontentloaded' }))!.text()
    expect(html).toContain(`<link rel="canonical" href="${own}">`)
    await expect(publicPage.getByTestId('public-status-component')).toContainText('Backups', { timeout: 30_000 })
    await expect(publicPage).toHaveURL(`${own}/`)
    await expect(publicPage.getByTestId('public-auth-cta')).toHaveCount(0)
    if (SHOTS) await publicPage.screenshot({ path: `${SHOTS}/status-domain-public.png`, fullPage: true })
    const read = (path: string) => publicPage.evaluate(async (url) => (await fetch(url)).text(), path)
    expect(await read('/index.md')).toContain(`Live status: ${own}`)
    const sitemap = await read('/sitemap.xml')
    expect(sitemap).toContain(`<loc>${own}</loc>`)
    expect(sitemap).not.toContain('roadmap')

    // The tabs lead across the two hosts and back
    await publicPage.getByTestId('public-tab-roadmap').click()
    await expect(publicPage).toHaveURL(`${site}/roadmap`)
    await publicPage.getByTestId('public-tab-status').click()
    await expect(publicPage).toHaveURL(`${own}/`)

    // Nothing else is served there
    await publicPage.goto(`${own}/roadmap`, { waitUntil: 'domcontentloaded' })
    await expect(publicPage.getByRole('heading', { name: '404' })).toBeVisible()

    await page.getByTestId('status-domain-remove').click()
    await expect(page.getByTestId('status-domain-state')).toHaveCount(0)
    await expect(page.getByTestId('status-page-open')).toHaveAttribute('href', `${site}/status`)
  } finally {
    await visitor.close()
    await deleteProjectViaApi(page.request, slug).catch(() => undefined)
  }
})
