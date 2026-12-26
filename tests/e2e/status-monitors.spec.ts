import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { statusMonitor } from '../../server/database/schema/status'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Status tool smoke coverage. Only heartbeat monitors are used, so no test reaches an external network. The tests share one project and run serially. Set STATUS_E2E_SHOTS to a directory to
 * save screenshots of the pages.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const SHOTS = process.env.STATUS_E2E_SHOTS || ''

const RUN = Date.now()
const PROJECT_SLUG = `e2e-status-${RUN}`

let projectId = ''

test.describe.configure({ mode: 'serial' })

async function login(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

test.afterAll(async ({ browser }) => {
  if (!projectId) return
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await deleteProjectViaApi(page.request, PROJECT_SLUG)
  } finally {
    await page.close()
  }
})

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

test('status is gated by the project tool switch', async ({ page }) => {
  await login(page)
  const createResponse = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Status ${RUN}`, slug: PROJECT_SLUG },
  })
  expect(createResponse.status()).toBe(201)
  projectId = (await createResponse.json()).data.project.id as string
  const activate = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(activate.ok(), await activate.text()).toBeTruthy()

  await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('status-disabled')).toBeVisible({ timeout: 30_000 })

  const api = await page.request.get(`/api/status/projects/${projectId}/monitors`)
  expect(api.status()).toBe(403)

  const on = await page.request.put(`/api/projects/${PROJECT_SLUG}`, { data: { settings: { statusEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('status-empty')).toBeVisible({ timeout: 30_000 })
  await shot(page, 'status-empty')
})

test('status settings turn alert emails on and list who gets them', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('status-settings-link').click()
  await expect(page).toHaveURL(/\/dashboard\/status\/settings/)
  const alerts = page.getByTestId('status-settings-alerts')
  await expect(alerts).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('status-settings-integrations-link')).toBeVisible()

  try {
    const toggle = page.getByTestId('status-settings-email-toggle')
    if ((await toggle.getAttribute('data-state')) === 'checked') await toggle.click()
    await expect(page.getByTestId('status-settings-subscriber')).toHaveCount(0)
    await toggle.click()
    await expect(page.getByTestId('status-settings-subscriber')).toHaveCount(1)

    // The same setting through the API, as an agent would read it.
    const api = await page.request.get(`/api/status/projects/${projectId}/subscription`)
    expect(api.ok()).toBeTruthy()
    const body = (await api.json()).data
    expect(body.subscribed).toBe(true)
    expect(body.subscribers).toHaveLength(1)
    await shot(page, 'status-settings')
  } finally {
    // Later tests take monitors down; nobody here should get alert mail for them.
    await page.request.put(`/api/status/projects/${projectId}/subscription`, { data: { subscribed: false } })
  }
})

test('an admin adds a heartbeat monitor that goes up after a ping', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('status-add-monitor').click()
  await page.getByTestId('status-type-heartbeat').click()
  await page.getByTestId('status-monitor-name').fill('Nightly backup')
  await shot(page, 'status-dialog')
  await page.getByTestId('status-monitor-save').click()

  // A new heartbeat opens its page, which shows the ping URL.
  await expect(page.getByTestId('status-heartbeat')).toBeVisible({ timeout: 30_000 })
  const pingUrl = await page.getByTestId('status-heartbeat').locator('input').inputValue()
  expect(pingUrl).toContain('/api/public/heartbeat/')

  const ping = await page.request.post(new URL(pingUrl).pathname)
  expect(ping.ok()).toBeTruthy()

  await page.getByTestId('status-check-now').click()
  await expect(page.locator('[data-status="up"]').first()).toBeVisible({ timeout: 30_000 })
  await shot(page, 'status-detail')

  await page.getByRole('link', { name: 'Status' }).first().click()
  await expect(page).toHaveURL(/\/dashboard\/status$/)
  await expect(page.getByTestId('status-summary')).toContainText('All monitors are up', { timeout: 30_000 })
})

test('a down monitor shows an open incident that members can acknowledge', async ({ page }) => {
  await login(page)
  // A heartbeat that never pings, with no grace: once its interval passes, one check confirms the outage.
  const created = await page.request.post(`/api/status/projects/${projectId}/monitors`, {
    data: { name: 'Weekly export', type: 'heartbeat', config: { graceSeconds: 0 }, intervalSeconds: 60 },
  })
  expect(created.status()).toBe(201)
  const monitorId = (await created.json()).data.id as string
  // Not overdue until the interval has passed: instead of waiting a real minute, move the stored
  // creation time back by just over the interval (60s, no grace). First check the API stored "now",
  // so a future-dated createdAt or extra grace in the check would still fail this test.
  // (The overdue arithmetic itself is unit-tested in tests/status-evaluate.test.ts.)
  const [stored] = await db
    .select({ createdAt: statusMonitor.createdAt })
    .from(statusMonitor)
    .where(eq(statusMonitor.id, monitorId))
  expect(Math.abs(Date.now() - stored!.createdAt.getTime())).toBeLessThan(15_000)
  await db
    .update(statusMonitor)
    .set({ createdAt: new Date(stored!.createdAt.getTime() - 61_000) })
    .where(eq(statusMonitor.id, monitorId))
  // The server's own tick may be checking the overdue monitor at this moment (409): ask again shortly.
  await expect(async () => {
    const check = await page.request.post(`/api/status/projects/${projectId}/monitors/${monitorId}/check`)
    expect(check.ok(), await check.text()).toBeTruthy()
    expect((await check.json()).data.monitor.status).toBe('down')
  }).toPass({ timeout: 30_000 })

  await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('status-open-incidents')).toBeVisible({ timeout: 30_000 })
  await shot(page, 'status-down')
  await page.getByTestId('status-open-incidents').getByRole('button', { name: 'Acknowledge' }).click()
  await expect(page.getByTestId('status-open-incidents')).toContainText('Acknowledged', { timeout: 30_000 })
})

test('All projects lists the monitors of every project with Status on', async ({ page }) => {
  await login(page)
  const extraSlug = `e2e-status-all-${RUN}`
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Status All ${RUN}`, slug: extraSlug },
  })
  expect(created.status()).toBe(201)
  const extraId = (await created.json()).data.project.id as string
  try {
    const on = await page.request.put(`/api/projects/${extraSlug}`, { data: { settings: { statusEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    const monitor = await page.request.post(`/api/status/projects/${extraId}/monitors`, {
      data: { name: 'Nightly backup', type: 'heartbeat', intervalSeconds: 3600 },
    })
    expect(monitor.status()).toBe(201)
    const extraMonitorId = (await monitor.json()).data.id as string

    const switched = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
    expect(switched.ok(), await switched.text()).toBeTruthy()

    const api = await page.request.get(`/api/status/combined?projects=${projectId},${extraId}`)
    expect(api.ok(), await api.text()).toBeTruthy()
    const data = (await api.json()).data
    expect(data.projects.map((p: { id: string }) => p.id).sort()).toEqual([projectId, extraId].sort())
    expect(data.monitors.every((m: { projectId: string }) => [projectId, extraId].includes(m.projectId))).toBe(true)

    await page.goto('/dashboard/status', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('project-scope-chips')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-sidebar="sidebar"] a[href="/dashboard/status"]')).toBeVisible()
    const extraGroup = page.getByTestId(`status-group-${extraId}`)
    await expect(extraGroup).toContainText('Nightly backup')
    // The project with a monitor down comes first, and its incident names the project.
    await expect(page.locator('[data-testid^="status-group-"]').first()).toHaveAttribute(
      'data-testid',
      `status-group-${projectId}`
    )
    await expect(page.getByTestId('status-open-incidents')).toContainText(`E2E Status ${RUN}`)
    await shot(page, 'status-all-projects')

    // Row actions act on the monitor's own project, not the last active one.
    await extraGroup.getByRole('button', { name: 'Actions for Nightly backup' }).click()
    await page.getByRole('menuitem', { name: 'Pause' }).click()
    await expect(page.getByTestId(`status-monitor-${extraMonitorId}`)).toContainText('Paused', { timeout: 30_000 })
    await expect(page.getByTestId('project-scope-chips')).toBeVisible()
    await extraGroup.getByRole('button', { name: 'Actions for Nightly backup' }).click()
    await page.getByRole('menuitem', { name: 'Resume' }).click()
    await expect(page.getByTestId(`status-monitor-${extraMonitorId}`)).not.toContainText('Paused', { timeout: 30_000 })

    // Narrowing to one project keeps only its group.
    await page.getByTestId(`project-scope-chip-${extraId}`).click()
    await expect(page).toHaveURL(new RegExp(`projects=${extraId}`))
    await expect(page.getByTestId(`status-group-${projectId}`)).toHaveCount(0)
    await expect(extraGroup).toBeVisible()

    // A monitor opens without switching project.
    await extraGroup.getByRole('link', { name: 'Nightly backup' }).click()
    await expect(page).toHaveURL(new RegExp(`/dashboard/status/[^?]+\\?project=${extraId}`))
    await expect(page.getByText('Nightly backup').first()).toBeVisible({ timeout: 30_000 })
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId } }).catch(() => undefined)
    await deleteProjectViaApi(page.request, extraSlug).catch(() => undefined)
  }
})
