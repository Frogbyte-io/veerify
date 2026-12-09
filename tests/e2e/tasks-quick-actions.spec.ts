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
 * Stage 09A: the Done checkbox with Undo, select mode with the bulk bar, and the X / D shortcuts. One project with
 * Tasks on in this file's own workspace; the tests share it and run serially.
 */
const RUN = Date.now()
const SLUG = `e2e-quick-${RUN}`

let projectId = ''
let projectB = ''
let owner: TasksTestUser

type Task = { id: string; key: string; status: string; position: number; projectId: string | null }

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'quick')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId],
  })
})

async function login(page: Page) {
  // These tests are short: sign-in's rate limit (a few per 10 s per address) may answer 429; wait it out once.
  try {
    await loginViaProgrammaticPage(page, owner)
  } catch (error) {
    if (!String(error).includes('(429)')) throw error
    await page.waitForTimeout(11_000)
    await loginViaProgrammaticPage(page, owner)
  }
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E Quick ${RUN}`, slug: SLUG } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>, space = projectId) {
  const response = await request.post(`/api/tasks/projects/${space}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as Task
}

async function stored(request: APIRequestContext, id: string, space = projectId): Promise<Task | null> {
  const response = await request.get(`/api/tasks/projects/${space}/${id}`, { maxRetries: 1 })
  if (response.status() === 404) return null
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data as Task
}

/** Undo on the toast that says `text` (an earlier toast may still be showing its own Undo). */
async function undo(page: Page, text: string | RegExp) {
  await page.locator('[data-sonner-toast]', { hasText: text }).getByRole('button', { name: 'Undo' }).click()
}

async function columnKeys(page: Page, status: string): Promise<string[]> {
  return page
    .getByTestId(`tasks-column-${status}`)
    .locator('[data-testid^="task-card-"]')
    .evaluateAll((cards) =>
      cards
        .map((card) => card.getAttribute('data-testid') || '')
        .filter((id) => /^task-card-[A-Z0-9]+-\d+$/.test(id))
        .map((id) => id.replace('task-card-', ''))
    )
}

test('ticking a card moves it to Done; Undo puts it back in its slot', async ({ page }) => {
  test.slow()
  await login(page)
  const a = await createTask(page.request, { title: `Alpha ${RUN}`, status: 'todo' })
  const b = await createTask(page.request, { title: `Bravo ${RUN}`, status: 'todo' })
  const c = await createTask(page.request, { title: `Charlie ${RUN}`, status: 'todo' })

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-card-${b.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  expect(await columnKeys(page, 'todo')).toEqual([a.key, b.key, c.key])

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/tasks/bulk') && r.request().method() === 'POST')
  await page.getByTestId(`task-done-${b.key}`).click()
  // Optimistic: in Done before the server answers.
  await expect(page.getByTestId('tasks-column-done').getByTestId(`task-card-${b.key}`)).toBeVisible()
  expect((await saved).ok()).toBeTruthy()
  await expect(page.getByTestId(`task-done-${b.key}`)).toHaveAttribute('aria-checked', 'true')
  expect((await stored(page.request, b.id))?.status).toBe('done')

  await undo(page, 'marked done')
  await expect(page.getByTestId('tasks-column-todo').getByTestId(`task-card-${b.key}`)).toBeVisible()
  await expect.poll(async () => (await stored(page.request, b.id))?.status).toBe('todo')
  expect((await stored(page.request, b.id))?.position).toBe(b.position)
  await expect.poll(() => columnKeys(page, 'todo')).toEqual([a.key, b.key, c.key])
})

test('a refused change is rolled back with an error; an unanswered one is re-read', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Refused ${RUN}`, status: 'in_progress' })
  await page.goto('/tasks?layout=list', { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`tasks-list-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  const check = row.getByTestId(`task-done-${task.key}`)

  // Refused (4xx): nothing changed, so the row goes back at once.
  await page.route('**/api/tasks/bulk', (route) =>
    route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"message":"Boom"}}' })
  )
  await check.click()
  await expect(page.getByText('Boom').first()).toBeVisible()
  await expect(check).toHaveAttribute('aria-checked', 'false')
  await expect(row).toContainText('In progress')
  await page.unroute('**/api/tasks/bulk')

  // No usable answer (the request may have landed): the list re-reads the task as saved.
  await page.route('**/api/tasks/bulk', (route) => route.abort('connectionreset'))
  const reread = page.waitForResponse(
    (r) => r.url().includes(`/api/tasks/projects/${projectId}`) && r.request().method() === 'GET'
  )
  await check.click()
  await expect(page.getByText('Could not confirm the change').first()).toBeVisible()
  await reread
  await expect(check).toHaveAttribute('aria-checked', 'false')
  await page.unroute('**/api/tasks/bulk')
  expect((await stored(page.request, task.id))?.status).toBe('in_progress')
})

test('My tasks: select two, set status, Undo; delete two, Undo restores both', async ({ page }) => {
  test.slow()
  await login(page)
  const one = await createTask(page.request, { title: `Bulk one ${RUN}`, status: 'backlog' }, 'personal')
  const two = await createTask(page.request, { title: `Bulk two ${RUN}`, status: 'todo' }, 'personal')

  await page.goto('/tasks/mine', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${one.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('my-tasks-select').click()
  await page.getByTestId(`task-row-${one.key}`).click()
  await page.getByTestId(`task-select-${two.key}`).click()
  await expect(page.getByTestId('task-bulk-count')).toHaveText('2 selected')

  await page.getByTestId('task-bulk-status').click()
  await page.getByTestId('task-bulk-status-review').click()
  await expect(page.getByText('2 tasks moved to Review')).toBeVisible()
  await expect.poll(async () => (await stored(page.request, one.id, 'personal'))?.status).toBe('review')
  expect((await stored(page.request, two.id, 'personal'))?.status).toBe('review')
  await undo(page, '2 tasks moved to Review')
  await expect.poll(async () => (await stored(page.request, one.id, 'personal'))?.status).toBe('backlog')
  expect((await stored(page.request, two.id, 'personal'))?.status).toBe('todo')

  await page.getByTestId('task-bulk-delete').click()
  await expect(page.getByTestId(`task-row-${one.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-row-${two.key}`)).toHaveCount(0)
  await expect(page.getByTestId('task-bulk-bar')).toHaveCount(0)
  await expect.poll(async () => await stored(page.request, one.id, 'personal')).toBeNull()
  await undo(page, '2 tasks deleted')
  await expect(page.getByTestId(`task-row-${one.key}`)).toBeVisible()
  await expect(page.getByTestId(`task-row-${two.key}`)).toBeVisible()
  await expect.poll(async () => (await stored(page.request, two.id, 'personal'))?.status).toBe('todo')
})

test('keyboard: X selects the focused rows, D marks them done, Esc clears; the palette lists both', async ({
  page,
}) => {
  await login(page)
  const first = await createTask(page.request, { title: `Key one ${RUN}`, status: 'todo' })
  const second = await createTask(page.request, { title: `Key two ${RUN}`, status: 'todo' })
  const third = await createTask(page.request, { title: `Key three ${RUN}`, status: 'todo' })
  await page.goto('/tasks?layout=list', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`tasks-list-row-${first.key}`)).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId(`tasks-list-row-${first.key}`).focus()
  await page.keyboard.press('x')
  await page.getByTestId(`tasks-list-row-${second.key}`).focus()
  await page.keyboard.press('x')
  await expect(page.getByTestId('task-bulk-count')).toHaveText('2 selected')
  await page.keyboard.press('d')
  await expect.poll(async () => (await stored(page.request, first.id))?.status).toBe('done')
  expect((await stored(page.request, second.id))?.status).toBe('done')
  expect((await stored(page.request, third.id))?.status).toBe('todo')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('task-bulk-bar')).toHaveCount(0)

  // D on a focused row without a selection.
  await page.getByTestId(`tasks-list-row-${third.key}`).focus()
  await page.keyboard.press('d')
  await expect.poll(async () => (await stored(page.request, third.id))?.status).toBe('done')

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog')
  await expect(palette.getByText('Select task')).toBeVisible()
  await expect(palette.getByText('Mark done (selected or focused task)')).toBeVisible()
})

test('All projects: New task asks for the project and creates the task there', async ({ page }) => {
  test.slow()
  await login(page)
  const slugB = `${SLUG}-b`
  const created = await page.request.post('/api/projects', { data: { name: `E2E Second ${RUN}`, slug: slugB } })
  expect(created.status(), await created.text()).toBe(201)
  projectB = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${slugB}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const all = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
  expect(all.ok(), await all.text()).toBeTruthy()

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-new')).toBeEnabled()
  await page.getByTestId('tasks-new').click()
  const picker = page.getByTestId('task-create-project')
  await expect(picker).toBeVisible()
  await picker.selectOption(projectB)
  await page.getByTestId('task-create-title').fill(`Picked ${RUN}`)
  const saved = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectB}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  expect((await saved).status()).toBe(201)
  const list = await page.request.get(`/api/tasks/projects/${projectB}`, { maxRetries: 1 })
  const titles = ((await list.json()).data as { title: string }[]).map((task) => task.title)
  expect(titles).toContain(`Picked ${RUN}`)

  // Next time, the project used last is picked first.
  await page.keyboard.press('n')
  await expect(page.getByTestId('task-create-project')).toHaveValue(projectB)
})

test('quick-create: picking another project clears an epic that does not exist there', async ({ page }) => {
  await login(page)
  const epic = await page.request.post(`/api/tasks/projects/${projectId}/epics`, { data: { title: `Epic ${RUN}` } })
  expect(epic.status(), await epic.text()).toBe(201)
  const epicId = (await epic.json()).data.id as string
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-board')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-new').click()
  const picker = page.getByTestId('task-create-project')
  await expect(picker).toHaveValue(projectId)
  await page.getByTestId('task-create-epic').selectOption(epicId)

  const other = await picker
    .locator('option')
    .evaluateAll(
      (options, current) =>
        options.map((o) => (o as HTMLOptionElement).value).find((v) => v !== current && v !== 'personal'),
      projectId
    )
  expect(other).toBeTruthy()
  const lists = page.waitForResponse((r) => r.url().endsWith(`/api/tasks/projects/${other}/epics`))
  await picker.selectOption(other!)
  expect((await lists).ok()).toBeTruthy()
  await expect(page.getByTestId('task-create-epic')).toHaveCount(0)
  await picker.selectOption(projectId)
  await expect(page.getByTestId('task-create-epic')).toHaveValue('')
})

/** Switches the active project the way the project switcher does, from inside the page. */
async function switchProject(page: Page, id: string) {
  await page.evaluate(async (projectId) => {
    const response = await fetch('/api/projects/active', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId }),
    })
    if (!response.ok) throw new Error(await response.text())
    window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: { projectId } }))
  }, id)
}

test('a write still pending when the project changes never shows the old project on the new board', async ({
  page,
}) => {
  await login(page)
  const inA = await createTask(page.request, { title: `Pending in A ${RUN}`, status: 'todo' })
  const inB = await createTask(page.request, { title: `Shown in B ${RUN}`, status: 'todo' }, projectB)
  await page.goto('/tasks?layout=list', { waitUntil: 'domcontentloaded' })
  const rowA = page.getByTestId(`tasks-list-row-${inA.key}`)
  await expect(rowA).toBeVisible({ timeout: PAGE_LOAD })

  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/tasks/bulk', async (route) => {
    await held
    await route.continue()
  })
  await rowA.getByTestId(`task-done-${inA.key}`).click()
  await switchProject(page, projectB)
  await expect(page.getByTestId(`tasks-list-row-${inB.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(rowA).toHaveCount(0)

  const answered = page.waitForResponse((r) => r.url().endsWith('/api/tasks/bulk'))
  release()
  await answered
  await page.waitForTimeout(300)
  await expect(rowA).toHaveCount(0)
  await expect(page.getByTestId(`tasks-list-row-${inB.key}`)).toBeVisible()
  await page.unroute('**/api/tasks/bulk')
  // The write itself still landed in A.
  expect((await stored(page.request, inA.id))?.status).toBe('done')
  await switchProject(page, projectId)
})

test('quick-create: a late failure for a project picked earlier does not clear choices made since', async ({
  page,
}) => {
  await login(page)
  const epic = await page.request.post(`/api/tasks/projects/${projectId}/epics`, { data: { title: `Late ${RUN}` } })
  expect(epic.status(), await epic.text()).toBe(201)
  const epicId = (await epic.json()).data.id as string
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-board')).toBeVisible({ timeout: PAGE_LOAD })

  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/tasks/projects/${projectB}/epics`, async (route) => {
    await held
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"message":"Boom"}}' })
  })
  await page.getByTestId('tasks-new').click()
  const picker = page.getByTestId('task-create-project')
  await picker.selectOption(projectB)
  await picker.selectOption(projectId)
  await page.getByTestId('task-create-epic').selectOption(epicId)
  const failed = page.waitForResponse((r) => r.url().endsWith(`/api/tasks/projects/${projectB}/epics`))
  release()
  await failed
  await page.waitForTimeout(200)
  await expect(page.getByTestId('task-create-epic')).toHaveValue(epicId)
  await expect(page.getByTestId('task-create-lists-error')).toHaveCount(0)
  await page.unroute(`**/api/tasks/projects/${projectB}/epics`)
})
