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
 * Stage 12E: the menu's two entries into /tasks (a project's Tasks on its board with its views column, My tasks on
 * My focus), quick capture, Suggested for you (Take it, Not now), Plan my day and the Today group, on desktop and on
 * a phone.
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectId = ''
const keys = { due: '', grab: '', grab2: '', started: '' }

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'focus')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

function localDate(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-focus-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Focus ${RUN}`, slug } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    const me = [owner.userId]
    keys.started = (
      await createTask(page.request, { title: 'Board revision', status: 'in_progress', assigneeIds: me })
    ).key
    keys.due = (
      await createTask(page.request, {
        title: 'Send the quote',
        status: 'todo',
        dueDate: localDate(1),
        assigneeIds: me,
      })
    ).key
    keys.grab = (await createTask(page.request, { title: 'Order enclosures', status: 'todo' })).key
    keys.grab2 = (await createTask(page.request, { title: 'Label the cable drawer', status: 'todo' })).key
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

test('My tasks opens on My focus: capture, suggestions, Take it, Not now, Plan my day', async ({ page }) => {
  test.slow()
  await login(page)
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-focus')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-view-title')).toContainText('My focus')
  await expect(page.getByTestId('tasks-crumb')).toHaveText(/My tasks/)
  await expect(page.getByTestId('task-focus-summary')).toContainText('1 in progress')
  await expect(page.getByTestId('task-focus-group-now')).toBeVisible()
  await expect(page.getByTestId(`task-row-${keys.started}`)).toBeVisible()

  // Quick capture: "tomorrow" becomes the due date, the task lands in Personal.
  await page.getByTestId('task-capture-input').fill('order spare cables tomorrow')
  await page.getByTestId('task-capture-add').click()
  await expect(page.getByText(/Added ME-\d+ to Personal · due/)).toBeVisible()
  await expect(page.getByTestId('task-focus-groups').getByText('Order spare cables')).toBeVisible()

  // Tags: `@` opens the people (Enter picks), `#` files it in a project, `!high` sets the priority; the chips under
  // the field show what will happen before Add.
  const capture = page.getByTestId('task-capture-input')
  await capture.pressSequentially('@')
  await expect(page.getByTestId(`task-capture-option-${owner.userId}`)).toBeVisible()
  await capture.press('Enter')
  await expect(capture).toHaveValue('@E2E ')
  await capture.pressSequentially('label the cable drawers #e2efocus !high friday')
  await expect(page.getByTestId('task-capture-preview-destination')).toHaveText(`E2E Focus ${RUN}`)
  await expect(page.getByTestId(`task-capture-preview-person-${owner.userId}`)).toBeVisible()
  await expect(page.getByTestId('task-capture-preview-priority')).toHaveText('High')
  await page.getByTestId('task-capture-add').click()
  await expect(page.getByText(new RegExp(`Added [A-Z0-9]+-\\d+ to E2E Focus ${RUN} · due`))).toBeVisible()
  await expect(page.getByTestId('task-focus-groups').getByText('Label the cable drawers')).toBeVisible()

  // Suggested for you: ready with nobody on it (Take it / Not now). Each task shows once: the due task of mine is
  // already in Ready, so it is not suggested again.
  const suggestions = page.getByTestId('task-suggestions')
  await expect(suggestions.getByTestId(`task-suggestion-${keys.grab2}`)).toContainText('Nobody on it')
  await expect(page.getByTestId(`task-row-${keys.due}`)).toBeVisible()
  await expect(suggestions.getByTestId(`task-suggestion-${keys.due}`)).toHaveCount(0)
  const grab = suggestions.getByTestId(`task-suggestion-${keys.grab}`)
  await expect(grab).toContainText('Nobody on it')
  await grab.getByTestId('task-suggestion-take').click()
  await expect(page.getByText(`${keys.grab} is yours and on Today`)).toBeVisible()
  await expect(page.getByTestId('task-focus-hint-today')).toContainText('0 of 1 done')
  await suggestions.getByTestId(`task-suggestion-${keys.grab2}`).getByTestId('task-suggestion-not-now').click()
  await expect(page.getByTestId(`task-suggestion-${keys.grab2}`)).toHaveCount(0)

  // Plan my day: today's picks are ticked; add the started task and set the day.
  await page.getByTestId('task-plan-day-open').click()
  const dialog = page.getByTestId('task-plan-day')
  await expect(dialog.getByTestId(`task-plan-day-pick-${keys.grab}`)).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByTestId(`task-plan-day-pick-${keys.started}`).click()
  await expect(dialog.getByTestId('task-plan-day-count')).toHaveText('2 picked')
  await dialog.getByTestId('task-plan-day-set').click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('task-focus-hint-today')).toContainText('0 of 2 done')
  // The started task moved to Today: Now says so instead of "nothing in progress"; the summary still counts it.
  await expect(page.getByTestId('task-focus-empty-now')).toHaveText('The task in progress is on Today.')
  await expect(page.getByTestId('task-focus-summary')).toContainText('1 in progress')
  const day = await page.request.get(`/api/tasks/day?day=${localDate()}`)
  expect(((await day.json()).data.tasks as { key: string }[]).map((t) => t.key)).toEqual([keys.grab, keys.started])
})

test("the project's Tasks opens on its board, follows the menu, remembers the layout", async ({ page }) => {
  test.slow()
  await login(page)
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  const menuLink = page.getByTestId('app-sidebar').locator(`a[href="/tasks?project=${projectId}"]`)
  await expect(menuLink).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('app-sidebar').locator('a[href="/tasks"]')).toContainText('My tasks')
  await menuLink.click()
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
  const nav = page.getByTestId('tasks-project-nav')
  await expect(nav.getByTestId('tasks-project-nav-name')).toHaveText(`E2E Focus ${RUN}`)
  await expect(page.getByTestId('tasks-crumb')).toContainText(`E2E Focus ${RUN}`)
  await expect(page.getByTestId('tasks-changed')).toHaveCount(0)

  // Assigned to me is a preset of the project, not an unsaved change.
  await nav.getByTestId('task-project-view-mine').click()
  await expect.poll(() => new URL(page.url()).searchParams.get('assignee')).toBe('mine')
  await expect(page.getByTestId('tasks-view-title')).toContainText('Assigned to me')
  await expect(page.getByTestId('tasks-changed')).toHaveCount(0)

  // The list layout is remembered for the next visit.
  await page.getByTestId('tasks-layout-list').click()
  await expect(page.getByTestId('task-groups')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('layout')).toBeNull()
  await expect
    .poll(async () => (await (await page.request.get('/api/tasks/preferences')).json()).data.projectLayout)
    .toBe('list')
  await page.goto(`/tasks?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-groups')).toBeVisible({ timeout: PAGE_LOAD })

  // Back to My tasks from the views column.
  await nav.getByTestId('tasks-project-nav-mine').click()
  await expect(page.getByTestId('task-focus')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-nav')).toBeVisible()
  // My tasks lists projects as links to their Tasks.
  await page.getByTestId(`task-project-shortcut-${projectId}`).click()
  await expect.poll(() => new URL(page.url()).search).toBe(`?project=${projectId}`)
  await expect(page.getByTestId('tasks-project-nav')).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('My focus and the views sheet work on a phone', async ({ page }) => {
    test.slow()
    await login(page)
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-capture-input')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('task-plan-day-open')).toBeVisible()
    await expect(page.getByTestId('tasks-new-fab')).toBeEnabled({ timeout: PAGE_LOAD })
    await page.getByTestId('tasks-view-title').click()
    const sheet = page.getByTestId('tasks-views-sheet')
    await expect(sheet.getByText('My tasks')).toBeVisible()
    await sheet.getByTestId(`task-project-shortcut-${projectId}`).click()
    await expect(sheet).toBeHidden()
    await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBe(projectId)
    await page.getByTestId('tasks-view-title').click()
    await expect(page.getByTestId('tasks-project-sheet-nav')).toBeVisible()
    await expect(page.getByTestId('tasks-project-sheet-nav-mine')).toBeVisible()
  })
})
