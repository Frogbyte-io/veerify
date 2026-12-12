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
 * Stage 12A: Needs / Unlocks in the task panel, Ready / Blocked chips on rows, the "now ready" toast, cycles refused,
 * the Waiting status (dialog, box, chip, the Waiting view, It arrived), on desktop and on a phone.
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'deps')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-deps-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Deps ${RUN}`, slug } })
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

async function stored(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/tasks/projects/${projectId}/${id}`)
  expect(response.status()).toBe(200)
  return (await response.json()).data as {
    status: string
    readiness: string | null
    needs: { key: string }[]
    waiting: { reason: string | null; until: string | null } | null
  }
}

async function openPanel(page: Page, task: { key: string }) {
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${task.key}&taskProject=${projectId}`, {
    waitUntil: 'domcontentloaded',
  })
  const panel = page.getByTestId('task-detail-panel')
  await expect(panel.getByTestId('task-detail-fields')).toBeVisible({ timeout: PAGE_LOAD })
  // The panel's buttons answer only once the page is hydrated.
  await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
  return panel
}

async function addNeed(page: Page, panel: ReturnType<Page['getByTestId']>, other: { key: string }) {
  await panel.getByTestId('task-needs-add').click()
  await page.getByTestId('task-needs-add-search').fill(other.key)
  await page.getByTestId(`task-needs-add-option-${other.key}`).click()
}

test('links tasks from the panel, shows Ready / Blocked, says what a completion made ready, refuses cycles', async ({
  page,
}) => {
  await login(page)
  const first = await createTask(page.request, { title: `Schematic ${RUN}`, status: 'todo' })
  const second = await createTask(page.request, { title: `Layout ${RUN}`, status: 'todo' })

  const panel = await openPanel(page, second)
  await expect(panel.getByTestId('task-needs')).toContainText('Nothing. It can start now.')
  await addNeed(page, panel, first)
  await expect(panel.getByTestId(`task-needs-${first.key}`)).toBeVisible()
  await expect(panel.getByTestId('task-readiness-blocked')).toBeVisible()
  await expect.poll(async () => (await stored(page.request, second.id)).readiness).toBe('blocked')

  // The rows say it too.
  const blockedRow = page.locator(`[data-task-id="${second.id}"]`)
  await expect(blockedRow.getByTestId('task-chip-blocked')).toHaveText(`Needs ${first.key}`)
  const readyRow = page.locator(`[data-task-id="${first.id}"]`)
  await expect(readyRow.getByTestId('task-chip-ready')).toHaveText('Ready · unlocks 1')

  // A cycle is refused with the reason.
  const firstPanel = await openPanel(page, first)
  await expect(firstPanel.getByTestId(`task-unlocks-${second.key}`)).toBeVisible()
  await addNeed(page, firstPanel, second)
  await expect(page.getByText(`${second.key} already needs ${first.key}`).first()).toBeVisible()

  // Completing the need says what is ready now.
  await firstPanel.getByTestId('task-detail-done').click()
  await expect(page.getByText(`${first.key} done · ${second.key} now ready`).first()).toBeVisible()
  await expect.poll(async () => (await stored(page.request, second.id)).readiness).toBe('ready')

  // Removing the link from the other side.
  const again = await openPanel(page, second)
  await again.getByTestId(`task-needs-remove-${first.key}`).click()
  await expect(again.getByTestId('task-needs')).toContainText('Nothing. It can start now.')
  await expect.poll(async () => (await stored(page.request, second.id)).needs).toEqual([])
})

test('Waiting asks why and until when, shows in the Waiting view and comes back with It arrived', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Bring-up ${RUN}`, status: 'todo' })
  const panel = await openPanel(page, task)

  await panel.getByTestId('task-detail-status').click()
  await page.getByTestId('task-detail-status-waiting').click()
  const dialog = page.getByTestId('task-waiting-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('task-waiting-reason').fill('Replacement parts')
  await dialog.getByTestId('task-waiting-pick-14').click()
  await dialog.getByTestId('task-waiting-save').click()

  await expect(panel.getByTestId('task-waiting-box')).toContainText('Replacement parts')
  await expect.poll(async () => (await stored(page.request, task.id)).waiting?.reason).toBe('Replacement parts')
  expect((await stored(page.request, task.id)).status).toBe('waiting')

  await page.goto('/tasks?view=waiting', { waitUntil: 'domcontentloaded' })
  const row = page.locator(`[data-task-id="${task.id}"]`)
  await expect(row.getByTestId('task-chip-waiting')).toContainText('Replacement parts · back', { timeout: PAGE_LOAD })

  const again = await openPanel(page, task)
  await again.getByTestId('task-waiting-arrived').click()
  await expect.poll(async () => (await stored(page.request, task.id)).status).toBe('todo')
  expect((await stored(page.request, task.id)).waiting).toBeNull()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the full-screen task links a need and sets Waiting', async ({ page }) => {
    await login(page)
    const first = await createTask(page.request, { title: `Order boards ${RUN}`, status: 'todo' })
    const second = await createTask(page.request, { title: `Test boards ${RUN}`, status: 'todo' })
    const panel = await openPanel(page, second)
    await panel.getByTestId('task-dependencies').scrollIntoViewIfNeeded()
    await addNeed(page, panel, first)
    await expect(panel.getByTestId(`task-needs-${first.key}`)).toBeVisible()
    await expect.poll(async () => (await stored(page.request, second.id)).readiness).toBe('blocked')

    await panel.getByTestId('task-detail-status').click()
    await page.getByTestId('task-detail-status-waiting').click()
    const dialog = page.getByTestId('task-waiting-dialog')
    await dialog.getByTestId('task-waiting-reason').fill('A reply')
    await dialog.getByTestId('task-waiting-save').click()
    await expect(panel.getByTestId('task-waiting-box')).toContainText('A reply')
    await expect.poll(async () => (await stored(page.request, second.id)).waiting?.until).not.toBeNull()
  })
})
