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
 * Stage 12D: new tasks of a project are sorted in rounds (Priority, Start, Who) from the board's banner or the
 * header's Sort button, by keys on desktop and by tapping a card and then a column on phones, and applied at once.
 */
const RUN = Date.now()

let owner: TasksTestUser
const projects: Record<string, string> = {}

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'sort')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

/** Signs in and makes a fresh project (Tasks on) for this test, so each test sees only its own new tasks. */
async function loginWithProject(page: Page, label: string): Promise<string> {
  await loginViaProgrammaticPage(page, owner)
  if (!projects[label]) {
    const slug = `e2e-sort-${label}-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Sort ${label} ${RUN}`, slug } })
    expect(created.status(), await created.text()).toBe(201)
    projects[label] = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId: projects[label] } })
  expect(active.ok(), await active.text()).toBeTruthy()
  return projects[label]!
}

async function createTask(request: APIRequestContext, projectId: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function stored(request: APIRequestContext, projectId: string, id: string) {
  const response = await request.get(`/api/tasks/projects/${projectId}/${id}`)
  return (await response.json()).data as { status: string; priority: string; assignees: { id: string }[] }
}

test('desktop: keys sort three rounds, Z undoes, the review applies everything at once', async ({ page }) => {
  const projectId = await loginWithProject(page, 'desk')
  const bug = await createTask(page.request, projectId, { title: 'Fix crash on login', type: 'bug' })
  const guide = await createTask(page.request, projectId, { title: 'Write onboarding guide' })
  const launch = await createTask(page.request, projectId, { title: 'Plan spring launch' })

  await page.goto(`/tasks?view=all&project=${projectId}&layout=board`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-sort-banner')).toContainText('3 new tasks', { timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-sort-count')).toHaveText('3')
  await page.getByTestId('tasks-sort-banner-open').click()

  const sort = page.getByTestId('task-sort')
  await expect(sort.getByTestId('task-sort-title')).toContainText('Sort 3 new')
  // Newest first: launch, guide, bug.
  await expect(sort.getByTestId(`task-sort-card-${launch.key}`)).toBeVisible()
  await page.keyboard.press('1') // launch → Urgent
  await page.keyboard.press('3') // guide → Medium
  await page.keyboard.press('4') // bug → Low
  await expect(sort.getByTestId('task-sort-column-low').getByTestId(`task-sort-placed-${bug.key}`)).toBeVisible()
  await page.keyboard.press('z')
  await expect(sort.getByTestId(`task-sort-card-${bug.key}`)).toBeVisible()
  await page.keyboard.press('2') // bug → High
  await expect(sort.getByTestId('task-sort-column-high').getByTestId(`task-sort-placed-${bug.key}`)).toBeVisible()
  await expect(sort.getByTestId('task-sort-round-priority')).toContainText('3/3')

  await page.keyboard.press('Enter')
  await expect(sort.getByTestId('task-sort-round-start')).toHaveAttribute('aria-current', 'step')
  // By priority: launch (Urgent), bug (High), guide (Medium).
  await page.keyboard.press('n')
  await page.keyboard.press('n')
  await page.keyboard.press('w')
  await expect(sort.getByTestId('task-sort-column-wontdo').getByTestId(`task-sort-placed-${guide.key}`)).toBeVisible()

  await page.keyboard.press('Enter')
  await expect(sort.getByTestId('task-sort-round-who')).toContainText('0/2')
  await expect(sort.getByTestId(`task-sort-card-${guide.key}`)).toHaveCount(0)
  await page.keyboard.press('e') // launch → the owner (E2E …)
  await expect(sort.getByTestId(`task-sort-column-${owner.userId}`)).toContainText('Plan spring launch')
  // Suggest places the rest with a reason (rules: no AI key in this workspace).
  await sort.getByTestId('task-sort-suggest').click()
  await expect(sort.getByTestId(`task-sort-suggestion-${bug.key}`)).toContainText('Up for grabs')
  await expect(sort.getByTestId('task-sort-source')).toContainText('rules')
  await sort.getByTestId('task-sort-accept').click()

  await page.keyboard.press('Enter')
  const review = sort.getByTestId('task-sort-review')
  await expect(review).toContainText('3 tasks change')
  await expect(review.getByTestId(`task-sort-change-${launch.key}`)).toContainText(
    'priority Urgent, To do (now), assign'
  )
  await expect(review.getByTestId(`task-sort-change-${guide.key}`)).toContainText('close as won’t do')
  await review.getByTestId('task-sort-apply').click()
  await expect(sort).toBeHidden()
  await expect(page.getByTestId('tasks-sort-banner')).toBeHidden()
  await expect(page.getByTestId('tasks-sort')).toBeHidden()

  expect(await stored(page.request, projectId, launch.id)).toMatchObject({
    priority: 'urgent',
    status: 'todo',
    assignees: [{ id: owner.userId }],
  })
  expect(await stored(page.request, projectId, bug.id)).toMatchObject({
    priority: 'high',
    status: 'todo',
    assignees: [],
  })
  expect(await stored(page.request, projectId, guide.id)).toMatchObject({ priority: 'medium', status: 'done' })
})

test('desktop: drag places a card; Escape closes without saving', async ({ page }) => {
  const projectId = await loginWithProject(page, 'esc')
  const one = await createTask(page.request, projectId, { title: 'Order new chairs' })
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  // The header button shows on every layout; the banner only on the board.
  await expect(page.getByTestId('tasks-sort-count')).toHaveText('1', { timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-sort-banner')).toHaveCount(0)
  await page.getByTestId('tasks-sort').click()
  // Drag (pointer events) the card onto High.
  const card = page.getByTestId(`task-sort-card-${one.key}`)
  const high = page.getByTestId('task-sort-column-high')
  const from = (await card.boundingBox())!
  const to = (await high.boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 10)
  await page.mouse.down()
  await page.mouse.move(from.x + 60, from.y + 40, { steps: 4 })
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 8 })
  await page.mouse.up()
  await expect(high.getByTestId(`task-sort-placed-${one.key}`)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('task-sort')).toBeHidden()
  expect(await stored(page.request, projectId, one.id)).toMatchObject({ priority: 'none' })
  await expect(page.getByTestId('tasks-sort-count')).toHaveText('1')
})

test('desktop: a sort that keeps a task as it is marks it as sorted', async ({ page }) => {
  const projectId = await loginWithProject(page, 'kept')
  const one = await createTask(page.request, projectId, { title: 'Check the backups' })
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-sort-count')).toHaveText('1', { timeout: PAGE_LOAD })
  await page.getByTestId('tasks-sort').click()
  const sort = page.getByTestId('task-sort')
  await expect(sort.getByTestId(`task-sort-card-${one.key}`)).toBeVisible()
  await page.keyboard.press('5') // None: it has no priority already
  await expect(sort.getByTestId('task-sort-column-none').getByTestId(`task-sort-placed-${one.key}`)).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(sort.getByTestId('task-sort-round-start')).toHaveAttribute('aria-current', 'step')
  // Start and Who left unsorted.
  await sort.getByTestId('task-sort-next').click()
  await expect(sort.getByTestId('task-sort-round-who')).toHaveAttribute('aria-current', 'step')
  await sort.getByTestId('task-sort-next').click()
  const review = sort.getByTestId('task-sort-review')
  await expect(review).toContainText('No changes')
  await expect(review.getByTestId('task-sort-reviewed')).toContainText('1 task stays as it is')
  await expect(review.getByTestId('task-sort-apply')).toHaveText('Mark as sorted')
  await review.getByTestId('task-sort-apply').click()
  await expect(sort).toBeHidden()
  await expect(page.getByText('1 task marked as sorted')).toBeVisible()
  expect(await stored(page.request, projectId, one.id)).toMatchObject({ priority: 'none', status: 'backlog' })
  // It does not come back in the next sort.
  const left = await page.request.get(`/api/tasks/projects/${projectId}/sort?count=1`)
  expect((await left.json()).data.total).toBe(0)
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('tap a card, then a column; review and apply', async ({ page }) => {
    const projectId = await loginWithProject(page, 'phone')
    const first = await createTask(page.request, projectId, { title: 'Replace the router' })
    const second = await createTask(page.request, projectId, { title: 'Answer the supplier' })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=board`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-sort-banner')).toContainText('2 new tasks', { timeout: PAGE_LOAD })
    await page.getByTestId('tasks-sort-banner-open').tap()

    const sort = page.getByTestId('task-sort')
    await sort.getByTestId(`task-sort-card-${first.key}`).tap()
    await sort.getByTestId('task-sort-column-high').tap()
    await expect(sort.getByTestId('task-sort-column-high').getByTestId(`task-sort-placed-${first.key}`)).toBeVisible()
    await sort.getByTestId(`task-sort-card-${second.key}`).tap()
    await sort.getByTestId('task-sort-column-low').scrollIntoViewIfNeeded()
    await sort.getByTestId('task-sort-column-low').tap()
    await expect(sort.getByTestId('task-sort-round-priority')).toContainText('2/2')

    // Start and Who are skipped: nothing changes there.
    await sort.getByTestId('task-sort-next').tap()
    await sort.getByTestId('task-sort-next').tap()
    await sort.getByTestId('task-sort-next').tap()
    await expect(sort.getByTestId('task-sort-review')).toContainText('2 tasks change')
    await sort.getByTestId('task-sort-apply').tap()
    await expect(sort).toBeHidden()
    expect(await stored(page.request, projectId, first.id)).toMatchObject({ priority: 'high', status: 'backlog' })
    expect(await stored(page.request, projectId, second.id)).toMatchObject({ priority: 'low' })
  })
})
