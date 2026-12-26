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
 * Tasks follow-ups after Stage 11: the detail panel's editable chips and pinned composer (#181), moves with the drop
 * preview from the panel, the action sheet and the bulk bar (#180), a save that never settles timing out (#178), and
 * assigning from a People board card without dragging on a phone (#177).
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectA = ''
let projectB = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'panelmoves')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function makeProject(page: Page, name: string, slug: string) {
  const created = await page.request.post('/api/projects', { data: { tools: ['feedbackEnabled'], name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const id = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  return id
}

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectA) {
    projectA = await makeProject(page, `E2E Alpha ${RUN}`, `e2e-alpha-${RUN}`)
    projectB = await makeProject(page, `E2E Beta ${RUN}`, `e2e-beta-${RUN}`)
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function post<T>(request: APIRequestContext, url: string, data: Record<string, unknown>) {
  const response = await request.post(url, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as T
}

const createTask = (request: APIRequestContext, space: string, data: Record<string, unknown>) =>
  post<{ id: string; key: string }>(request, `/api/tasks/projects/${space}`, data)

async function stored(request: APIRequestContext, space: string, id: string) {
  const response = await request.get(`/api/tasks/projects/${space}/${id}`, { maxRetries: 1 })
  if (response.status() !== 200) return null
  return (await response.json()).data as {
    key: string
    status: string
    priority: string
    dueDate: string | null
    projectId: string | null
    assignees: { id: string }[]
    labels: { name: string }[]
    epicId: string | null
  }
}

async function openPanel(page: Page, task: { key: string }, space: string) {
  await page.goto(`/tasks?view=all&project=${space}&layout=list&task=${task.key}&taskProject=${space}`, {
    waitUntil: 'domcontentloaded',
  })
  const panel = page.getByTestId('task-detail-panel')
  await expect(panel.getByTestId('task-detail-fields')).toBeVisible({ timeout: PAGE_LOAD })
  return panel
}

test('panel chips change status, priority, assignee and due date; the composer stays pinned', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectA, {
    title: `Chips ${RUN}`,
    description: Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n'),
  })
  const panel = await openPanel(page, task, projectA)

  await panel.getByTestId('task-detail-status').click()
  await page.getByTestId('task-detail-status-in_progress').click()
  await expect.poll(async () => (await stored(page.request, projectA, task.id))?.status).toBe('in_progress')

  await panel.getByTestId('task-detail-priority').click()
  await page.getByTestId('task-detail-priority-high').click()
  await expect.poll(async () => (await stored(page.request, projectA, task.id))?.priority).toBe('high')

  await panel.getByTestId('task-detail-assignees').click()
  await page.getByTestId(`task-detail-assignee-${owner.userId}`).click()
  await page.keyboard.press('Escape')
  await expect
    .poll(async () => (await stored(page.request, projectA, task.id))?.assignees.map((p) => p.id))
    .toEqual([owner.userId])

  await panel.getByTestId('task-detail-due').click()
  await page.getByTestId('task-detail-due-input').fill('2031-05-06')
  await page.getByTestId('task-detail-due-set').click()
  await expect.poll(async () => (await stored(page.request, projectA, task.id))?.dueDate).toBe('2031-05-06')
  await expect(panel.getByTestId('task-detail-due')).toContainText('May')

  // The composer is in the pinned footer, at the bottom of the panel, whatever the thread's length.
  const composer = panel.getByTestId('task-detail-composer')
  await expect(composer.getByTestId('task-comment-input')).toBeVisible()
  const panelBox = await panel.boundingBox()
  const composerBox = await composer.boundingBox()
  expect(Math.abs(panelBox!.y + panelBox!.height - (composerBox!.y + composerBox!.height))).toBeLessThan(2)
  await composer.getByTestId('task-comment-input').fill(`Pinned ${RUN}`)
  await composer.getByTestId('task-comment-submit').click()
  await expect(panel.getByText(`Pinned ${RUN}`).first()).toBeVisible({ timeout: PAGE_LOAD })
  await expect(composer).toBeVisible()
})

test('an empty task shows dashed chips; epic and labels are set from the context line', async ({ page }) => {
  await login(page)
  const epic = await post<{ id: string }>(page.request, `/api/tasks/projects/${projectA}/epics`, {
    title: `Context epic ${RUN}`,
  })
  await post<{ id: string }>(page.request, `/api/tasks/projects/${projectA}/labels`, {
    name: `ctx ${RUN}`.slice(0, 50),
  })
  const task = await createTask(page.request, projectA, { title: `Empty ${RUN}` })
  const panel = await openPanel(page, task, projectA)

  // Missing values are dashed chips that say what to add.
  for (const [id, text] of [
    ['task-detail-assignees', 'Assignee'],
    ['task-detail-due', 'Due date'],
    ['task-detail-priority', 'Priority'],
  ]) {
    await expect(panel.getByTestId(id)).toHaveAttribute('data-empty', 'true')
    await expect(panel.getByTestId(id)).toContainText(text)
  }
  // A chip reads as a control: a tooltip and a pointer.
  await expect(panel.getByTestId('task-detail-status')).toHaveAttribute('title', 'Change status')
  expect(await panel.getByTestId('task-detail-status').evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')

  const context = panel.getByTestId('task-detail-context')
  await context.getByTestId('task-detail-epic').click()
  await page.getByTestId(`task-detail-epic-${epic.id}`).click()
  await expect.poll(async () => (await stored(page.request, projectA, task.id))?.epicId).toBe(epic.id)
  await expect(context.getByTestId('task-detail-epic')).toContainText(`Context epic ${RUN}`)

  await context.getByTestId('task-detail-labels').click()
  await page.getByTestId(`task-detail-labels-option-${`ctx ${RUN}`.slice(0, 50)}`).click()
  await page.keyboard.press('Escape')
  await expect
    .poll(async () => (await stored(page.request, projectA, task.id))?.labels.map((l) => l.name))
    .toEqual([`ctx ${RUN}`.slice(0, 50)])
  await expect(context.getByTestId('task-detail-labels')).toContainText(`ctx ${RUN}`.slice(0, 50))
})

test('a save that never answers times out, says so, and later saves still go through', async ({ page }) => {
  test.slow()
  await login(page)
  const task = await createTask(page.request, projectA, { title: `Stuck ${RUN}` })
  const panel = await openPanel(page, task, projectA)
  let held = 0
  await page.route(`**/api/tasks/projects/${projectA}/${task.id}`, (route) => {
    if (route.request().method() === 'PATCH' && held++ === 0) return // never answered
    return route.continue()
  })
  await panel.getByTestId('task-detail-priority').click()
  await page.getByTestId('task-detail-priority-urgent').click()
  // Queued behind the stuck save; it runs once that one times out.
  await panel.getByTestId('task-detail-status').click()
  await page.getByTestId('task-detail-status-review').click()
  await expect(page.getByText(/took too long/).first()).toBeVisible({ timeout: 40_000 })
  await expect.poll(async () => (await stored(page.request, projectA, task.id))?.status).toBe('review')
  await expect(panel.getByTestId('task-detail-status')).toContainText('Review')
  await page.unroute(`**/api/tasks/projects/${projectA}/${task.id}`)
})

test('Move from the panel menu previews what drops, then the panel follows the task', async ({ page }) => {
  await login(page)
  const label = await post<{ id: string }>(page.request, `/api/tasks/projects/${projectA}/labels`, {
    name: `Only here ${RUN}`.slice(0, 50),
  })
  const task = await createTask(page.request, projectA, { title: `Panel move ${RUN}`, labelIds: [label.id] })
  const panel = await openPanel(page, task, projectA)
  await panel.getByTestId('task-detail-menu').click()
  await page.getByTestId('task-detail-move').click()
  const dialog = page.getByTestId('task-move-dialog')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-move-dialog-destination').selectOption(projectB)
  await expect(page.getByTestId('task-move-dialog-drops')).toContainText(`Only here ${RUN}`.slice(0, 50), {
    timeout: PAGE_LOAD,
  })
  await page.getByTestId('task-move-dialog-confirm').click()
  await expect(dialog).toBeHidden({ timeout: PAGE_LOAD })
  await expect.poll(() => new URL(page.url()).searchParams.get('taskProject')).toBe(projectB)
  const moved = new URL(page.url()).searchParams.get('task')!
  expect(moved).not.toBe(task.key)
  await expect(page.getByTestId('task-detail-key')).toHaveText(moved, { timeout: PAGE_LOAD })
  expect((await stored(page.request, projectB, task.id))?.labels).toEqual([])
})

test('Move from the action sheet opens the preview with the picked project', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectA, { title: `Sheet move ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectA}&layout=list`, { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  await row.hover()
  await page.getByTestId(`task-actions-${task.key}`).click()
  await page.getByTestId(`task-actions-move-${projectB}`).click()
  await expect(page.getByTestId('task-move-dialog-destination')).toHaveValue(projectB)
  await expect(page.getByTestId('task-move-dialog-keeps-all')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('task-move-dialog-confirm').click()
  await expect(page.getByTestId('task-move-dialog')).toBeHidden({ timeout: PAGE_LOAD })
  await expect.poll(async () => (await stored(page.request, projectB, task.id))?.projectId).toBe(projectB)
})

test('Move from the bulk bar moves several tasks after one combined preview', async ({ page }) => {
  await login(page)
  const one = await createTask(page.request, projectA, { title: `Bulk move one ${RUN}` })
  const two = await createTask(page.request, projectA, { title: `Bulk move two ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectA}&layout=list`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${one.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-select').click()
  await page.getByTestId(`task-select-${one.key}`).click()
  await page.getByTestId(`task-select-${two.key}`).click()
  await page.getByTestId('task-bulk-move').click()
  await page.getByTestId('task-move-dialog-destination').selectOption(projectB)
  await expect(page.getByTestId('task-move-dialog-confirm')).toHaveText(/Move 2/, { timeout: PAGE_LOAD })
  await page.getByTestId('task-move-dialog-confirm').click()
  await expect(page.getByTestId('task-move-dialog')).toBeHidden({ timeout: PAGE_LOAD })
  await expect.poll(async () => (await stored(page.request, projectB, one.id))?.projectId).toBe(projectB)
  expect((await stored(page.request, projectB, two.id))?.projectId).toBe(projectB)
})

test("a panel link naming the task's old project follows the task after a move", async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectA, { title: `Followed ${RUN}` })
  const moved = await page.request.post(`/api/tasks/projects/${projectA}/${task.id}/transfer`, {
    data: { to: projectB },
  })
  expect(moved.ok(), await moved.text()).toBeTruthy()
  const newKey = (await moved.json()).data.key as string
  await page.goto(`/tasks?view=all&layout=list&task=${task.key}&taskProject=${projectA}`, {
    waitUntil: 'domcontentloaded',
  })
  await expect(page.getByTestId('task-detail-title')).toContainText(`Followed ${RUN}`, { timeout: PAGE_LOAD })
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(newKey)
  expect(new URL(page.url()).searchParams.get('taskProject')).toBe(projectB)
  await expect(page.getByTestId('task-detail-done')).toBeEnabled()
})

test('a bulk move stops at a task whose losses changed after the preview, and moves it on the second confirm', async ({
  page,
}) => {
  await login(page)
  const one = await createTask(page.request, projectA, { title: `Plan one ${RUN}` })
  const two = await createTask(page.request, projectA, { title: `Plan two ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectA}&layout=list`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${two.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-select').click()
  await page.getByTestId(`task-select-${one.key}`).click()
  await page.getByTestId(`task-select-${two.key}`).click()
  await page.getByTestId('task-bulk-move').click()
  await page.getByTestId('task-move-dialog-destination').selectOption(projectB)
  await expect(page.getByTestId('task-move-dialog-keeps-all')).toBeVisible({ timeout: PAGE_LOAD })
  // After the preview, the second task gets a label the destination does not have.
  const label = await post<{ id: string }>(page.request, `/api/tasks/projects/${projectA}/labels`, {
    name: `Late ${RUN}`.slice(0, 50),
  })
  const patched = await page.request.patch(`/api/tasks/projects/${projectA}/${two.id}`, {
    data: { addLabelIds: [label.id] },
  })
  expect(patched.ok(), await patched.text()).toBeTruthy()
  await page.getByTestId('task-move-dialog-confirm').click()
  await expect(page.getByTestId('task-move-dialog-drops')).toContainText(`Late ${RUN}`.slice(0, 50), {
    timeout: PAGE_LOAD,
  })
  await expect.poll(async () => (await stored(page.request, projectB, one.id))?.projectId).toBe(projectB)
  expect((await stored(page.request, projectA, two.id))?.projectId).toBe(projectA)
  await page.getByTestId('task-move-dialog-confirm').click()
  await expect(page.getByTestId('task-move-dialog')).toBeHidden({ timeout: PAGE_LOAD })
  expect((await stored(page.request, projectB, two.id))?.labels).toEqual([])
})

test('filter chips switch between popover and sheet when the window crosses the phone width', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=all&project=${projectA}&layout=list`, { waitUntil: 'domcontentloaded' })
  // The list has loaded in the browser (the page is interactive): a chip clicked before that is lost.
  await expect(page.getByTestId('tasks-count').or(page.getByTestId('tasks-empty'))).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('task-chip-status').click({ timeout: PAGE_LOAD })
  const popover = page.locator('[data-slot="popover-content"]')
  await expect(popover).toBeVisible()
  // Crossing the breakpoint with the picker open closes it, leaving no overlay behind.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(popover).toHaveCount(0)
  await page.getByTestId('task-chip-status').click()
  const sheet = page.getByTestId('task-chip-status-sheet')
  await expect(sheet).toBeVisible()
  await sheet.getByText('Done', { exact: true }).click()
  await expect.poll(() => new URL(page.url()).searchParams.get('status')).toBe('done')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  // And back: a popover again.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByTestId('task-chip-status').click()
  await expect(popover).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('People board: tap Assign on a card and pick a person, no dragging', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, projectA, { title: `Tap assign ${RUN}` })
    await page.goto(`/tasks?view=all&project=${projectA}&layout=people`, { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId('task-people-column-none').getByTestId(`task-card-${task.key}`)
    await expect(card).toBeVisible({ timeout: PAGE_LOAD })
    await card.getByTestId(`task-people-assign-${task.key}`).tap()
    const picker = page.getByTestId('task-people-picker')
    await expect(picker).toBeVisible()
    await expect(picker.getByTestId('task-people-pick-none')).toBeDisabled()
    await picker.getByTestId(`task-people-pick-${owner.userId}`).tap()
    await expect(picker).toBeHidden()
    await expect
      .poll(async () => (await stored(page.request, projectA, task.id))?.assignees.map((p) => p.id))
      .toEqual([owner.userId])
    await expect(
      page.getByTestId(`task-people-column-${owner.userId}`).getByTestId(`task-card-${task.key}`)
    ).toBeVisible({ timeout: PAGE_LOAD })
  })

  test('the full-screen panel edits a chip and keeps the composer at the bottom', async ({ page }) => {
    // A stand-in visual viewport the test can shrink like the on-screen keyboard does.
    await page.addInitScript(() => {
      const listeners: Array<() => void> = []
      // Everything floating-ui reads too (menus position against the visual viewport).
      const fake = {
        height: window.innerHeight,
        width: window.innerWidth,
        offsetTop: 0,
        offsetLeft: 0,
        pageTop: 0,
        pageLeft: 0,
        scale: 1,
        addEventListener: (_: string, listener: () => void) => listeners.push(listener),
        removeEventListener: () => {},
        fire: () => listeners.forEach((listener) => listener()),
      }
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake })
      ;(window as unknown as { __fakeViewport: typeof fake }).__fakeViewport = fake
    })
    await login(page)
    const task = await createTask(page.request, projectA, { title: `Phone chips ${RUN}` })
    const panel = await openPanel(page, task, projectA)
    await panel.getByTestId('task-detail-status').tap()
    await page.getByTestId('task-detail-status-done').tap()
    await expect.poll(async () => (await stored(page.request, projectA, task.id))?.status).toBe('done')
    const composer = panel.getByTestId('task-detail-composer')
    const box = await composer.boundingBox()
    expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBeGreaterThanOrEqual(840)
    await composer.getByTestId('task-comment-input').tap()
    await expect(composer.getByTestId('task-comment-input')).toBeFocused()
    // The on-screen keyboard shrinks the visible viewport: the composer and its button stay above it.
    await page.evaluate(() => {
      const fake = (window as unknown as { __fakeViewport: { height: number; offsetTop: number; fire: () => void } })
        .__fakeViewport
      fake.height = 500
      fake.offsetTop = 40
      fake.fire()
    })
    await expect
      .poll(async () => {
        const submit = await composer.getByTestId('task-comment-submit').boundingBox()
        return submit ? submit.y + submit.height : 9999
      })
      .toBeLessThanOrEqual(541)
  })
})
