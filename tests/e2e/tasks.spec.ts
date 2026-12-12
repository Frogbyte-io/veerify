import { expect, test, type Locator, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { getActiveProjectViaApi, switchProjectFromSidebar } from './helpers/projects'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
  openProjectTasks,
  openTaskFullPage,
} from './helpers/tasks-user'

/**
 * Tasks tool (Stage 01B): gating, board, drag and drop, quick-create, the task page and settings.
 * The tests share one project and run serially, as this file's own user in its own workspace.
 */

const RUN = Date.now()
const PROJECT_SLUG = `e2e-tasks-${RUN}`
const OTHER_SLUG = `e2e-tasks-b-${RUN}`
const OTHER_NAME = `E2E Tasks B ${RUN}`
// A second project without Tasks, to switch to.
const PLAIN_NAME = `E2E Tasks Plain ${RUN}`

let owner: TasksTestUser

let projectId = ''

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'board')
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, owner)
    const plain = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: PLAIN_NAME, slug: `e2e-tasks-plain-${RUN}` },
    })
    expect(plain.status(), await plain.text()).toBe(201)
  } finally {
    await page.close()
  }
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function taskKey(page: Page): Promise<string> {
  const response = await page.request.get(`/api/tasks/projects/${projectId}/settings`, { maxRetries: 1 })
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
  // The app scrolls smoothly (html { scroll-behavior: smooth }); jump instead so the boxes below are final.
  for (const el of [target, card])
    await el.evaluate((node) => node.scrollIntoView({ block: 'nearest', behavior: 'instant' }))
  const from = await card.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error('card or column not visible')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 })
  // Drop mid-way down the column's visible part: once scrolled, its top edge can sit at the viewport's top.
  const bottom = Math.min(to.y + to.height, page.viewportSize()?.height ?? to.y + to.height)
  // Near the column's left edge: on the one Tasks page a column can be cut off by the board's right edge.
  await page.mouse.move(to.x + Math.min(to.width / 2, 60), (Math.max(to.y, 0) + bottom) / 2, { steps: 20 })
  await page.mouse.up()
}

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId],
  })
})

test('tasks is gated by the project tool switch', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the Tasks pages on first visit.
  test.slow()
  await login(page)
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Tasks ${RUN}`, slug: PROJECT_SLUG },
  })
  expect(created.status()).toBe(201)
  projectId = (await created.json()).data.project.id as string
  const activate = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(activate.ok(), await activate.text()).toBeTruthy()

  // Tasks off: the one Tasks page refuses that project filter and offers no shortcut to it.
  await page.goto(`/tasks?view=all&project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-error')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-project-shortcut-${projectId}`)).toHaveCount(0)
  expect((await page.request.get(`/api/tasks/projects/${projectId}`, { maxRetries: 1 })).status()).toBe(403)

  const on = await page.request.put(`/api/projects/${PROJECT_SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await openProjectTasks(page, projectId)
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-project-shortcut-${projectId}`)).toBeVisible()
  await expect(page.getByTestId('app-sidebar').getByRole('link', { name: 'Tasks', exact: true })).toBeVisible()
})

test('pressing N opens quick-create and the new task lands on the board', async ({ page }) => {
  await login(page)
  const key = await taskKey(page)
  await openProjectTasks(page, projectId)
  await expect(page.getByTestId('tasks-new')).toBeEnabled({ timeout: PAGE_LOAD })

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

  const card = page.getByTestId('task-cross-column-backlog').getByTestId(`task-card-${key}-1`)
  await expect(card).toBeVisible({ timeout: PAGE_LOAD })
  await expect(card).toContainText('New onboarding')
})

test('a card dragged to another column stays there after reload', async ({ page }) => {
  await login(page)
  const task = { key: `${await taskKey(page)}-1` }
  await openProjectTasks(page, projectId)
  const card = page.getByTestId(`task-card-${task.key}`)
  await expect(page.getByTestId('task-cross-column-backlog').getByTestId(`task-card-${task.key}`)).toBeVisible({
    timeout: PAGE_LOAD,
  })

  const moved = page.waitForResponse((r) => /\/move$/.test(r.url()) && r.request().method() === 'POST')
  await dragCard(page, card, page.getByTestId('task-cross-column-in_progress'))
  expect((await moved).ok()).toBeTruthy()

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-cross-column-in_progress').getByTestId(`task-card-${task.key}`)).toBeVisible({
    timeout: PAGE_LOAD,
  })

  // The card's title is a link too, so the board works from the keyboard: it opens the detail panel (Stage 11C).
  await page.getByTestId(`task-card-link-${task.key}`).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.key}`))
  await expect(page.getByTestId('task-detail-title')).toBeVisible({ timeout: PAGE_LOAD })
})

test('a task opened from a filtered list is renamed and Back keeps the filters', async ({ page }) => {
  await login(page)
  const key = `${await taskKey(page)}-1`
  await openProjectTasks(page, projectId, { layout: 'list', extra: { priority: 'high' } })
  // Keyboard users open a task through its link: Enter opens the large modal, and Open as page its own page.
  await page.getByTestId(`task-row-link-${key}`).focus({ timeout: PAGE_LOAD })
  await page.keyboard.press('Enter')
  await page.getByTestId('task-modal-page').click({ timeout: PAGE_LOAD })

  await expect(page).toHaveURL(new RegExp(`/tasks/${key}`))
  await expect(page.getByTestId('task-page')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByRole('heading', { name: key })).toBeVisible()
  const saved = page.waitForResponse(
    (r) => r.url().includes('/api/tasks/projects/') && r.request().method() === 'PATCH'
  )
  await page.getByTestId('task-title').fill('Onboarding checklist')
  await page.getByTestId('task-title').press('Enter')
  expect((await saved).ok()).toBeTruthy()

  await page.getByRole('link', { name: 'Back to tasks' }).click()
  await expect(page).toHaveURL(/\/tasks\?(?=.*layout=list)(?=.*priority=high)/)
  await expect(page.getByTestId(`task-row-${key}`)).toContainText('Onboarding checklist', { timeout: PAGE_LOAD })
})

test('a task reopened while its save is pending is read only after that save', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Before reopen' })
  await openProjectTasks(page, projectId)
  await page.getByTestId(`task-card-link-${task.key}`).click({ timeout: 90_000 })
  await openTaskFullPage(page)
  await expect(page.getByTestId('task-title')).toHaveValue('Before reopen', { timeout: 30_000 })

  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/tasks/projects/*/${task.id}`, async (route) => {
    if (route.request().method() === 'PATCH') await held
    await route.continue()
  })
  let earlyReads = 0
  let released = false
  page.on('request', (request) => {
    if (request.method() === 'GET' && request.url().endsWith(`/${task.id}`) && !released) earlyReads++
  })
  await page.getByTestId('task-title').fill('After reopen')
  await page.getByTestId('task-title').press('Enter')

  // Leave and reopen in the app while the save is held: the reopened panel must not read the task yet.
  await page.getByRole('link', { name: 'Back to tasks' }).click()
  await page.getByTestId(`task-card-link-${task.key}`).click({ timeout: 30_000 })
  await expect(page.getByTestId('task-detail-loading')).toBeVisible()
  await page.waitForTimeout(1000)
  released = true
  release()
  await expect(page.getByTestId('task-detail-title')).toContainText('After reopen', { timeout: 30_000 })
  expect(earlyReads).toBe(0)
  await page.unroute(`**/api/tasks/projects/*/${task.id}`)
})

test('a second title edit queued when the page is left is in the first read after reopening', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Queued before' })
  await openProjectTasks(page, projectId)
  await page.getByTestId(`task-card-link-${task.key}`).click({ timeout: 90_000 })
  await openTaskFullPage(page)
  await expect(page.getByTestId('task-title')).toHaveValue('Queued before', { timeout: 30_000 })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let patches = 0
  await page.route(`**/api/tasks/projects/*/${task.id}`, async (route) => {
    if (route.request().method() === 'PATCH' && patches++ === 0) await held
    await route.continue()
  })
  await page.getByTestId('task-title').fill('First edit')
  await page.getByTestId('task-title').press('Enter')
  await page.getByTestId('task-title').fill('Second edit')
  await page.getByTestId('task-title').press('Enter')
  // Leave while the first save is held and the second is queued behind it, then open the task in the panel.
  await page.getByRole('link', { name: 'Back to tasks' }).click()
  await page.getByTestId(`task-card-link-${task.key}`).click({ timeout: 30_000 })
  await expect(page.getByTestId('task-detail-loading')).toBeVisible()
  await page.waitForTimeout(500)
  release()
  // The panel's first read waits for both saves: it never shows "First edit".
  const title = page.getByTestId('task-detail-title')
  await expect(title).toContainText('Second edit', { timeout: 30_000 })
  await page.unroute(`**/api/tasks/projects/*/${task.id}`)
})

test('a task is deleted from its page after confirming', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Throwaway' })
  await page.goto(`/tasks/${task.key.toLowerCase()}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue('Throwaway', { timeout: PAGE_LOAD })
  await page.getByTestId('task-delete').click()
  await page.getByTestId('task-delete-confirm').click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(page.getByTestId('tasks-page')).toBeVisible({ timeout: PAGE_LOAD })
  const gone = await page.request.get(`/api/tasks/projects/${projectId}/${task.id}`, { maxRetries: 1 })
  expect(gone.status()).toBe(404)
})

test('a description typed and left without blurring is still saved', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Unsaved edits' })
  await openProjectTasks(page, projectId)
  await page.getByTestId(`task-card-${task.key}`).click({ timeout: PAGE_LOAD })
  await openTaskFullPage(page)
  await expect(page.getByTestId('task-description')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('task-description').fill('Typed, then browser Back')
  const saved = page.waitForResponse(
    (r) => r.url().includes('/api/tasks/projects/') && r.request().method() === 'PATCH'
  )
  await page.goBack()
  expect((await saved).ok()).toBeTruthy()
  const stored = await page.request.get(`/api/tasks/projects/${projectId}/${task.key}`, { maxRetries: 1 })
  expect((await stored.json()).data.description).toBe('Typed, then browser Back')
})

test('switching project on a task page keeps the newly picked project', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Stay or go' })
  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue('Stay or go', { timeout: PAGE_LOAD })
  await switchProjectFromSidebar(page, { projectName: PLAIN_NAME })
  // The switcher leaves project pages; the task page must not switch back to the task's project on the way.
  await expect(page).not.toHaveURL(new RegExp(`/tasks/${task.key}`), { timeout: 15_000 })
  await page.waitForTimeout(2_000)
  expect((await getActiveProjectViaApi(page.request)).name).toBe(PLAIN_NAME)
})

test('an unknown task key shows not found', async ({ page }) => {
  await login(page)
  await page.goto('/tasks/NOPE-999', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
})

test('an admin changes the task key and the board uses it', async ({ page }) => {
  await login(page)
  const newKey = `T${String(RUN).slice(-6)}`
  await openProjectTasks(page, projectId)
  // The project's ⋯ menu on the one Tasks page.
  await page.getByTestId('tasks-project-menu').click({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-project-settings').click()
  await expect(page).toHaveURL(/\/tasks\/settings\?project=/)

  const keyInput = page.getByTestId('tasks-settings-key')
  await expect(keyInput).toBeEditable({ timeout: PAGE_LOAD })
  await keyInput.fill(newKey.toLowerCase())
  await expect(keyInput).toHaveValue(newKey)
  await page.getByTestId('tasks-settings-retention').fill('30')
  await page.getByTestId('tasks-settings-save').click()
  await expect(page.getByTestId('tasks-settings-save')).toBeDisabled({ timeout: 15_000 })
  // Save is disabled while it saves too: wait for the stored key, not the button.
  await expect.poll(() => taskKey(page), { timeout: 15_000 }).toBe(newKey)

  await openProjectTasks(page, projectId)
  await expect(page.getByTestId(`task-card-${newKey}-1`)).toBeVisible({ timeout: PAGE_LOAD })
})

test('notification settings offer a task assigned toggle', async ({ page }) => {
  await login(page)
  await page.goto('/settings?tab=notifications', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('pref-task-assigned')).toBeVisible({ timeout: PAGE_LOAD })
})

test('moves still pending when the project filter changes never show on the new board', async ({ page }) => {
  await login(page)
  // Project B, with Tasks on and one task of its own.
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: OTHER_NAME, slug: OTHER_SLUG },
  })
  expect(created.status()).toBe(201)
  const otherId = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${OTHER_SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const otherTask = await page.request.post(`/api/tasks/projects/${otherId}`, { data: { title: 'Only in B' } })
  expect(otherTask.status()).toBe(201)
  const otherKey = (await otherTask.json()).data.key as string

  const first = await createTask(page, { title: 'Held move one' })
  const second = await createTask(page, { title: 'Held move two' })

  // Hold both move responses until after the switch.
  const held: { continue: () => Promise<void> }[] = []
  await page.route('**/move', (route) => {
    held.push(route)
  })

  await openProjectTasks(page, projectId)
  const firstCard = page.getByTestId(`task-card-${first.key}`)
  await expect(firstCard).toBeVisible({ timeout: PAGE_LOAD })
  await dragCard(page, firstCard, page.getByTestId('task-cross-column-in_progress'))
  await expect.poll(() => held.length).toBe(1)
  // Let the first drop settle (Sortable animates it) before starting the next drag.
  await expect(page.getByTestId('task-cross-column-in_progress').getByTestId(`task-card-${first.key}`)).toBeVisible()
  // No copy of the dropped card stays behind in the column it left (it made the next drag there take the wrong card).
  await expect(page.getByTestId('task-cross-column-backlog').getByTestId(`task-card-${first.key}`)).toHaveCount(0)
  await page.waitForTimeout(300)
  // Todo: on screen at 1280 px (Review sits past the Waiting column, off the board's right edge).
  await dragCard(page, page.getByTestId(`task-card-${second.key}`), page.getByTestId('task-cross-column-todo'))
  await expect.poll(() => held.length).toBe(2)

  // Another project picked from the shortcuts (in the app, not a reload), then the board again.
  await page.getByTestId(`task-project-shortcut-${otherId}`).click()
  await page.getByTestId('tasks-layout-board').click()
  await expect(page.getByTestId(`task-card-${otherKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-card-${first.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-card-${second.key}`)).toHaveCount(0)

  for (const route of held) await route.continue()
  await page.waitForTimeout(2_000)
  await expect(page.getByTestId(`task-card-${otherKey}`)).toBeVisible()
  await expect(page.getByTestId(`task-card-${first.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-card-${second.key}`)).toHaveCount(0)
  await expect(page.getByText('Could not move the task')).toHaveCount(0)
})
