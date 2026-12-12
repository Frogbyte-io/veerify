import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
} from './helpers/tasks-user'

/**
 * Stage 12K: the AI summary of a long description shows above the clamped description in the task panel, the phone
 * sheet and the task page. The summary itself is written by a background job with the workspace's AI key; here the
 * task read is stubbed to carry one.
 */
const RUN = Date.now()
const SUMMARY = `Order ten boards after the layout sign-off ${RUN}.`
const DESCRIPTION = Array.from({ length: 30 }, (_, i) => `Step ${i + 1} of the bring-up plan.`).join('\n\n')

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'summary')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-summary-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Summary ${RUN}`, slug } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

/** Every read of the task answers with a summary, as the job would have written it. */
async function stubSummary(page: Page, task: { id: string; key: string }) {
  await page.route(`**/api/tasks/projects/${projectId}/*`, async (route) => {
    const url = new URL(route.request().url())
    const ref = decodeURIComponent(url.pathname.split('/').pop() || '')
    if (route.request().method() !== 'GET' || (ref !== task.id && ref.toUpperCase() !== task.key)) {
      return route.fallback()
    }
    const response = await route.fetch()
    const body = await response.json()
    body.data.summary = { text: SUMMARY, generatedAt: new Date().toISOString() }
    await route.fulfill({ response, json: body })
  })
}

async function openPanel(page: Page, task: { key: string }) {
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${task.key}&taskProject=${projectId}`, {
    waitUntil: 'domcontentloaded',
  })
  const panel = page.getByTestId('task-detail-panel')
  await expect(panel.getByTestId('task-detail-fields')).toBeVisible({ timeout: PAGE_LOAD })
  return panel
}

test('the panel shows the summary above the shorter clamped description; Show more opens it', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Bring-up ${RUN}`, status: 'todo', description: DESCRIPTION })
  await stubSummary(page, task)
  const panel = await openPanel(page, task)

  const summary = panel.getByTestId('task-description-summary')
  await expect(summary).toContainText(SUMMARY)
  const clamp = panel.getByTestId('task-detail-description-clamp')
  expect((await summary.boundingBox())!.y).toBeLessThan((await clamp.boundingBox())!.y)
  // Three lines under a summary.
  expect((await clamp.boundingBox())!.height).toBeLessThan(120)
  await clamp.getByTestId('task-detail-description-clamp-more').click()
  await expect(panel.getByTestId('task-detail-description')).toContainText('Step 30 of the bring-up plan.')
  await expect(panel.getByText('Step 30 of the bring-up plan.')).toBeVisible()
})

test('a task without a summary shows only the clamped description', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `No key ${RUN}`, status: 'todo', description: DESCRIPTION })
  const panel = await openPanel(page, task)
  await expect(panel.getByTestId('task-detail-description')).toContainText('Step 1 of the bring-up plan.')
  await expect(panel.getByTestId('task-description-summary')).toHaveCount(0)
})

test('the task page shows the summary and clamps the description under it', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Page ${RUN}`, status: 'todo', description: DESCRIPTION })
  await stubSummary(page, task)
  await page.goto(`/tasks/${task.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const summary = page.getByTestId('task-description-summary')
  await expect(summary).toContainText(SUMMARY, { timeout: PAGE_LOAD })
  const clamp = page.getByTestId('task-description-clamp')
  await expect(clamp.getByTestId('task-description-clamp-more')).toHaveText('Show more')
  await clamp.getByTestId('task-description-clamp-more').click()
  await expect(page.getByText('Step 30 of the bring-up plan.')).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the full-screen task shows the summary first', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Phone ${RUN}`, status: 'todo', description: DESCRIPTION })
    await stubSummary(page, task)
    const panel = await openPanel(page, task)
    const summary = panel.getByTestId('task-description-summary')
    await expect(summary).toBeInViewport()
    await expect(summary).toContainText(SUMMARY)
    await expect(panel.getByTestId('task-detail-fields')).toBeInViewport()
  })
})
