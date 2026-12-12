import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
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
 * Stage 11C on the one Tasks page: a row opens the task's detail panel (Mark done, comments, ⋯ menu) and the People
 * board reassigns by moving cards (a personal task asks for a project first).
 */
const RUN = Date.now()
const SLUG = `e2e-people-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'people')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E People ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, space: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${space}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function stored(request: APIRequestContext, space: string, id: string) {
  const response = await request.get(`/api/tasks/projects/${space}/${id}`, { maxRetries: 1 })
  return (await response.json()).data as { status: string; key: string; assignees: { id: string }[] }
}

/** SortableJS listens to native drag events; small mouse steps let it see the drag start and the target. */
async function dragCard(page: Page, card: Locator, target: Locator) {
  for (const el of [target, card])
    await el.evaluate((node) => node.scrollIntoView({ block: 'nearest', behavior: 'instant' }))
  const from = await card.boundingBox()
  const to = await target.boundingBox()
  if (!from || !to) throw new Error('card or column not visible')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 })
  const bottom = Math.min(to.y + to.height, page.viewportSize()?.height ?? to.y + to.height)
  await page.mouse.move(to.x + Math.min(to.width / 2, 60), (Math.max(to.y, 0) + bottom) / 2, { steps: 20 })
  await page.mouse.up()
}

test('a row opens the detail panel: Mark done, an internal comment, the full page from the menu', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectId, {
    title: `Panel ${RUN}`,
    description: `Some detail ${RUN}`,
    assigneeIds: [owner.userId],
  })
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  await row.getByRole('link', { name: `Panel ${RUN}` }).click()

  const panel = page.getByTestId('task-detail-panel')
  await expect(panel).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.key}`))
  await expect(page.getByTestId('task-detail-title')).toContainText(`Panel ${RUN}`, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-detail-description')).toContainText(`Some detail ${RUN}`)

  // An internal comment stays in Veerify.
  await panel.getByTestId('task-comment-input').fill(`Note ${RUN}`)
  await panel.getByTestId('task-comment-internal').click()
  await panel.getByTestId('task-comment-submit').click()
  await expect(panel.getByTestId('task-comment-internal-badge')).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId('task-detail-done').click()
  await expect(page.getByTestId('task-detail-done')).toContainText('Reopen', { timeout: PAGE_LOAD })
  await expect.poll(async () => (await stored(page.request, projectId, task.id)).status).toBe('done')

  await page.getByTestId('task-detail-menu').click()
  await expect(page.getByTestId('task-detail-full')).toHaveAttribute('href', new RegExp(`/tasks/${task.key}`))
  await page.keyboard.press('Escape')
  await page.getByTestId('task-detail-close').click()
  await expect(panel).toBeHidden()
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBeNull()
})

test("a panel link names the task's project, so it opens that task even when the list does not show it", async ({
  page,
}) => {
  await login(page)
  const task = await createTask(page.request, projectId, { title: `Linked ${RUN}` })
  // My tasks does not list this unassigned task, so the panel reads it through the project in the link.
  await page.goto(`/tasks?task=${task.key}&taskProject=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-detail-title')).toContainText(`Linked ${RUN}`, { timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${task.key}`)).toHaveCount(0)
})

test('People board: moving a card from Unassigned to me assigns me', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectId, { title: `Nobody yet ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectId}&layout=people`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-layout-people')).toHaveAttribute('aria-pressed', 'true', { timeout: PAGE_LOAD })
  const unassigned = page.getByTestId('task-people-column-none')
  const mine = page.getByTestId(`task-people-column-${owner.userId}`)
  const card = unassigned.getByTestId(`task-card-${task.key}`)
  await expect(card).toBeVisible({ timeout: PAGE_LOAD })
  await expect(mine).toBeVisible()
  await dragCard(page, card, mine)
  await expect(mine.getByTestId(`task-card-${task.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect
    .poll(async () => (await stored(page.request, projectId, task.id)).assignees.map((person) => person.id))
    .toEqual([owner.userId])
})

test('People board: a personal task moved to Unassigned asks for a project first', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, 'personal', { title: `Team this ${RUN}` })
  await page.goto('/tasks?view=all&layout=people', { waitUntil: 'domcontentloaded' })
  const mine = page.getByTestId(`task-people-column-${owner.userId}`)
  const card = mine.getByTestId(`task-card-${task.key}`)
  await expect(card).toBeVisible({ timeout: PAGE_LOAD })
  await dragCard(page, card, page.getByTestId('task-people-column-none'))
  const dialog = page.getByTestId('task-people-project-dialog')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-people-project').selectOption(projectId)
  await page.getByTestId('task-people-project-confirm').click()
  await expect(dialog).toBeHidden({ timeout: PAGE_LOAD })
  const personal = await page.request.get(`/api/tasks/projects/personal/${task.id}`, { maxRetries: 1 })
  expect(personal.status()).toBe(404)
  const moved = await page.request.get(`/api/tasks/projects/${projectId}/${task.id}`, { maxRetries: 1 })
  expect(moved.status()).toBe(200)
})

test('People board: a column holds and counts all its tasks, past the 100 a list page loads', async ({ page }) => {
  await login(page)
  const project = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Many ${RUN}`, slug: `${SLUG}-many` },
  })
  expect(project.status(), await project.text()).toBe(201)
  const manyId = (await project.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${SLUG}-many`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()

  const total = 110
  const keys: string[] = []
  for (let start = 0; start < total; start += 10) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(10, total - start) }, (_, i) =>
        createTask(page.request, manyId, { title: `Many ${start + i} ${RUN}`, assigneeIds: [owner.userId] })
      )
    )
    keys.push(...batch.map((task) => task.key))
  }

  // Any status, so recently updated tasks of every status compete for the first page.
  await page.goto(`/tasks?view=all&project=${manyId}&layout=people&status=`, { waitUntil: 'domcontentloaded' })
  const mine = page.getByTestId(`task-people-column-${owner.userId}`)
  await expect(mine.locator('h3 + span')).toHaveText(String(total), { timeout: PAGE_LOAD })
  // The first task created is the least recently updated: the one a single page leaves out.
  await expect(mine.getByTestId(`task-card-${keys[0]}`)).toHaveCount(1)
  await expect(page.getByTestId('tasks-more')).toHaveCount(0)
})

test('New task with only a description takes its first sentence as the title', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('tasks-new').click({ timeout: PAGE_LOAD })
  await page.getByTestId('task-create-description').fill(`Call the supplier ${RUN} about chairs. They were late.`)
  await expect(page.getByTestId('task-create-title')).toHaveAttribute(
    'placeholder',
    `Call the supplier ${RUN} about chairs`
  )
  const created = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const task = (await (await created).json()).data as { key: string; title: string; description: string }
  expect(task.title).toBe(`Call the supplier ${RUN} about chairs`)
  expect(task.description).toBe(`Call the supplier ${RUN} about chairs. They were late.`)
  await expect(page.getByTestId(`task-row-${task.key}`)).toBeVisible({ timeout: PAGE_LOAD })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a tapped row opens the task full screen; the back arrow closes it', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, projectId, { title: `Phone panel ${RUN}` })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
    const row = page.getByTestId(`task-row-${task.key}`)
    await expect(row).toBeVisible({ timeout: PAGE_LOAD })
    await row.getByRole('link', { name: `Phone panel ${RUN}` }).tap()
    const panel = page.getByTestId('task-detail-panel')
    await expect(panel).toBeVisible()
    const box = await panel.boundingBox()
    expect(Math.round(box?.width ?? 0)).toBe(390)
    await expect(page.getByTestId('task-detail-done')).toBeVisible({ timeout: PAGE_LOAD })
    await page.getByTestId('task-detail-close').tap()
    await expect(panel).toBeHidden()
  })
})
