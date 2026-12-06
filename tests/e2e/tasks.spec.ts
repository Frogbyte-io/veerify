import { expect, test, type Locator, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Tasks tool (Stage 01B): gating, board, drag and drop, quick-create, the task page and settings.
 * The tests share one project and run serially.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const PROJECT_SLUG = `e2e-tasks-${RUN}`

let projectId = ''

test.describe.configure({ mode: 'serial' })

async function login(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function taskKey(page: Page): Promise<string> {
  const response = await page.request.get(`/api/tasks/projects/${projectId}/settings`)
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.key as string
}

async function createTask(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

/** SortableJS listens to native drag events; small mouse steps let it see the drag start and the target. */
async function dragCard(page: Page, card: Locator, target: Locator) {
  const from = await card.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error('card or column not visible')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 })
  await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 20 })
  await page.mouse.up()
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

test('tasks is gated by the project tool switch', async ({ page }) => {
  await login(page)
  const created = await page.request.post('/api/projects', { data: { name: `E2E Tasks ${RUN}`, slug: PROJECT_SLUG } })
  expect(created.status()).toBe(201)
  projectId = (await created.json()).data.project.id as string
  const activate = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(activate.ok(), await activate.text()).toBeTruthy()

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('tasks-disabled')).toBeVisible({ timeout: 90_000 })
  expect((await page.request.get(`/api/tasks/projects/${projectId}`)).status()).toBe(403)

  const on = await page.request.put(`/api/projects/${PROJECT_SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-board')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('app-sidebar').getByRole('link', { name: 'Tasks', exact: true })).toBeVisible()
})

test('pressing N opens quick-create and the new task lands on the board', async ({ page }) => {
  await login(page)
  const key = await taskKey(page)
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-new')).toBeEnabled({ timeout: 30_000 })

  await page.locator('body').press('n')
  const dialog = page.getByTestId('task-create-dialog')
  await expect(dialog).toBeVisible()
  // Typing N in the title types the letter; it never opens a second dialog.
  await page.getByTestId('task-create-title').fill('')
  await page.getByTestId('task-create-title').pressSequentially('New onboarding')
  await expect(page.getByTestId('task-create-title')).toHaveValue('New onboarding')
  await page.getByTestId('task-create-type').selectOption('bug')
  await page.getByTestId('task-create-priority').selectOption('high')
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()

  const card = page.getByTestId('tasks-column-backlog').getByTestId(`task-card-${key}-1`)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card).toContainText('New onboarding')
})

test('a card dragged to another column stays there after reload', async ({ page }) => {
  await login(page)
  const task = { key: `${await taskKey(page)}-1` }
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId(`task-card-${task.key}`)
  await expect(page.getByTestId('tasks-column-backlog').getByTestId(`task-card-${task.key}`)).toBeVisible({
    timeout: 30_000,
  })

  const moved = page.waitForResponse((r) => /\/move$/.test(r.url()) && r.request().method() === 'POST')
  await dragCard(page, card, page.getByTestId('tasks-column-in_progress'))
  expect((await moved).ok()).toBeTruthy()

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-column-in_progress').getByTestId(`task-card-${task.key}`)).toBeVisible({
    timeout: 30_000,
  })
})
