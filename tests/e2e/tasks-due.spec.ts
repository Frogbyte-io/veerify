import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage, type LoginCredentials } from './helpers/auth'
import { createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
  chooseTaskChip,
  openProjectTasks,
} from './helpers/tasks-user'

/**
 * Stage 05A: due dates on cards, in the list and in quick-create; the due filter and My tasks grouped by due date;
 * following a task; the follow and reminder notification settings. One project; the tests run serially.
 */
const RUN = Date.now()
const SLUG = `e2e-tasks-due-${RUN}`

let projectId = ''
let userId = ''
let member: WorkspaceMemberFixture | null = null
const keys = { overdue: '', today: '', later: '', undated: '' }

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

// This file's own user and workspace: spec files run in parallel and must not share a user's active workspace.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'due')
})

/** A calendar date `days` from today in this machine's timezone (the browser's too). */
function day(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

async function login(page: Page, credentials: LoginCredentials = owner) {
  await loginViaProgrammaticPage(page, credentials)
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

test.afterAll(async () => {
  if (!owner) return
  // Hard deletes: this file's workspaces (projects, tasks, views, inbox rows) and users (personal tasks too).
  await cleanupTasksTestUsers({
    organizationIds: [...(await testUserOrganizationIds(owner.userId))],
    userIds: [owner.userId, member?.userId ?? ''],
  })
})

test('due dates on cards and in the list, the due filter and quick-create with a due date', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the board on first visit.
  test.slow()
  await loginViaProgrammaticPage(page, owner)
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Tasks Due ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await login(page)
  userId = (await (await page.request.get('/api/auth/session', { maxRetries: 1 })).json())?.data?.user?.id ?? ''
  expect(userId).toBeTruthy()
  const mine = { assigneeIds: [userId] }
  keys.overdue = (await createTask(page.request, { title: `Overdue ${RUN}`, dueDate: day(-3), ...mine })).key
  keys.today = (await createTask(page.request, { title: `Today ${RUN}`, dueDate: day(0), ...mine })).key
  keys.later = (await createTask(page.request, { title: `Later ${RUN}`, dueDate: day(30), ...mine })).key
  keys.undated = (await createTask(page.request, { title: `Undated ${RUN}`, ...mine })).key

  await openProjectTasks(page, projectId)
  const overdueDue = page.getByTestId(`task-card-${keys.overdue}`).getByTestId('task-due')
  await expect(overdueDue).toHaveAttribute('data-tone', 'overdue', { timeout: PAGE_LOAD })
  await expect(overdueDue).toHaveClass(/text-red-600/)
  await expect(page.getByTestId(`task-card-${keys.today}`).getByTestId('task-due')).toHaveAttribute(
    'data-tone',
    'today'
  )
  await expect(page.getByTestId(`task-card-${keys.later}`).getByTestId('task-due')).toHaveAttribute('data-tone', 'none')
  await expect(page.getByTestId(`task-card-${keys.undated}`).getByTestId('task-due')).toHaveCount(0)

  // Quick-create with a due date.
  await page.getByTestId('tasks-new').click()
  await page.getByTestId('task-create-title').fill(`Quick ${RUN}`)
  await page.getByTestId('task-create-due').fill(day(-1))
  const posted = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const quick = (await (await posted).json()).data as { key: string; dueDate: string }
  expect(quick.dueDate).toBe(day(-1))
  await expect(page.getByTestId(`task-card-${quick.key}`).getByTestId('task-due')).toHaveAttribute(
    'data-tone',
    'overdue'
  )

  // The due filter, kept in the URL.
  await chooseTaskChip(page, 'due', 'Overdue')
  await expect(page).toHaveURL(/due=overdue/)
  await expect(page.getByTestId(`task-card-${keys.overdue}`)).toBeVisible()
  await expect(page.getByTestId(`task-card-${quick.key}`)).toBeVisible()
  await expect(page.getByTestId(`task-card-${keys.today}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-card-${keys.undated}`)).toHaveCount(0)
  await chooseTaskChip(page, 'due', 'No due date')
  await expect(page.getByTestId(`task-card-${keys.undated}`)).toBeVisible()
  await expect(page.getByTestId(`task-card-${keys.overdue}`)).toHaveCount(0)
  await chooseTaskChip(page, 'due', 'Any due date')
  await expect(page).not.toHaveURL(/due=/)

  // The list sorts by due date, undated tasks last.
  await page.getByTestId('tasks-layout-list').click()
  await expect(page.getByTestId(`task-row-${keys.overdue}`)).toBeVisible()
  await chooseTaskChip(page, 'sort', 'Due date')
  await expect(page).toHaveURL(/sort=due/)
  const rows = page.locator('li[data-testid^="task-row-"]')
  await expect(rows).toHaveCount(5)
  const order = async () =>
    (await rows.evaluateAll((elements) => elements.map((el) => el.getAttribute('data-testid')))).map((id) =>
      (id || '').replace('task-row-', '')
    )
  await expect.poll(order).toEqual([keys.overdue, quick.key, keys.today, keys.later, keys.undated])
})

test('My tasks filters by due date and groups by it', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks/mine?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${keys.overdue}`)).toBeVisible({ timeout: PAGE_LOAD })
  await chooseTaskChip(page, 'group', 'Due date')
  await expect(page).toHaveURL(/group=due/)
  await expect(page.getByTestId('task-group-overdue').getByTestId(`task-row-${keys.overdue}`)).toBeVisible()
  await expect(page.getByTestId('task-group-today').getByTestId(`task-row-${keys.today}`)).toBeVisible()
  await expect(page.getByTestId('task-group-later').getByTestId(`task-row-${keys.later}`)).toBeVisible()
  await expect(page.getByTestId('task-group-none').getByTestId(`task-row-${keys.undated}`)).toBeVisible()
  const groups = await page
    .locator('[data-testid^="task-group-"]')
    .evaluateAll((elements) => elements.map((el) => el.getAttribute('data-testid')))
  expect(groups.filter((id) => id !== 'task-groups')).toEqual([
    'task-group-overdue',
    'task-group-today',
    'task-group-later',
    'task-group-none',
  ])

  await chooseTaskChip(page, 'due', 'Due today')
  await expect(page).toHaveURL(/due=today/)
  await expect(page.getByTestId(`task-row-${keys.today}`)).toBeVisible()
  await expect(page.getByTestId(`task-row-${keys.overdue}`)).toHaveCount(0)
})

test('follow and unfollow a task; followers hear about comments from others', async ({ page, browser }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Followed ${RUN}` })
  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  const follow = page.getByTestId('task-follow')
  // The creator follows automatically.
  await expect(follow).toHaveAttribute('data-following', 'true', { timeout: PAGE_LOAD })
  await expect(follow).toContainText('Following')
  await follow.click()
  await expect(follow).toHaveAttribute('data-following', 'false')
  await expect(follow).toContainText('Follow')
  await follow.click()
  await expect(follow).toHaveAttribute('data-following', 'true')

  const memberContext = await browser.newContext()
  const memberPage = await memberContext.newPage()
  const commentsAbout = async () => {
    const response = await page.request.get('/api/notifications?limit=50', { maxRetries: 1 })
    const list = (await response.json()).data.notifications as { type: string; title: string }[]
    return list.filter((item) => item.type === 'task_activity' && item.title.endsWith(`commented on ${task.key}`))
      .length
  }
  try {
    member = await createWorkspaceMember(memberPage.request, { organizationId: owner.organizationId })
    await login(memberPage, { email: member.email, password: member.password })
    const comment = async (body: string) => {
      const response = await memberPage.request.post(`/api/tasks/projects/${projectId}/${task.key}/comments`, {
        data: { body },
      })
      expect(response.status(), await response.text()).toBe(201)
    }
    await comment('First from the member')
    await expect.poll(commentsAbout).toBe(1)

    await follow.click()
    await expect(follow).toHaveAttribute('data-following', 'false')
    await comment('Second from the member')
    // Give a stray notification time to land before checking that none did.
    await page.waitForTimeout(500)
    expect(await commentsAbout()).toBe(1)
  } finally {
    await memberContext.close()
  }
})

test('notification settings: tasks you follow and due-date reminders', async ({ page }) => {
  await login(page)
  await page.goto('/settings?tab=notifications', { waitUntil: 'domcontentloaded' })
  const following = page.getByTestId('pref-task-following')
  await expect(following).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('pref-task-reminder-zone')).toContainText('Time zone:')
  const saved = (key: string) =>
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/notifications/preferences') &&
        r.request().method() === 'PUT' &&
        (r.request().postData() || '').includes(key)
    )

  const followingSaved = saved('taskFollowing')
  await following.click()
  expect((await followingSaved).ok()).toBeTruthy()

  const hourSaved = saved('taskReminderHour')
  await page.getByTestId('pref-task-reminder-hour').selectOption('7')
  expect((await hourSaved).ok()).toBeTruthy()

  const remindersSaved = saved('taskDueReminders')
  await page.getByTestId('pref-task-due-reminders').click()
  expect((await remindersSaved).ok()).toBeTruthy()
  await expect(page.getByTestId('pref-task-reminder-hour')).toBeDisabled()

  const prefs = (await (await page.request.get('/api/notifications/preferences', { maxRetries: 1 })).json()).data
  expect(prefs).toMatchObject({ taskFollowing: false, taskReminderHour: 7, taskDueReminders: false })
  expect(typeof prefs.taskReminderTimeZone).toBe('string')
})

test('notification settings: send to push and email, and the email address', async ({ page }) => {
  await login(page)
  // Due-date reminders off, so their menu waits for the row and their email choice does not count.
  const off = await page.request.put('/api/notifications/preferences', {
    data: { taskDueReminders: false },
    maxRetries: 1,
  })
  expect(off.ok()).toBeTruthy()
  await page.goto('/settings?tab=notifications', { waitUntil: 'domcontentloaded' })
  const menu = page.getByTestId('pref-channels-taskAssigned')
  await expect(menu).toBeVisible({ timeout: PAGE_LOAD })
  await expect(menu).toContainText('Push, Email')
  // Push only for rows that are not emailed.
  await page.getByTestId('pref-channels-newComments').click()
  await expect(page.getByTestId('pref-channel-newComments-push')).toBeVisible()
  await expect(page.getByTestId('pref-channel-newComments-email')).toHaveCount(0)
  await page.keyboard.press('Escape')

  const address = page.getByTestId('pref-notification-email')
  await expect(address).toBeVisible()
  await expect(address.getByRole('button', { name: 'Use another address' })).toBeVisible()

  const saved = (key: string) =>
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/notifications/preferences') &&
        r.request().method() === 'PUT' &&
        (r.request().postData() || '').includes(key)
    )
  await expect(page.getByTestId('pref-channels-taskDueReminders')).toBeDisabled()
  // With email off on every row that is on, the address field goes away.
  await menu.click()
  const emailSaved = saved('taskAssignedEmail')
  await page.getByTestId('pref-channel-taskAssigned-email').click()
  expect((await emailSaved).ok()).toBeTruthy()
  await page.keyboard.press('Escape')
  await expect(menu).toContainText('Push')
  await expect(menu).not.toContainText('Email')
  await expect(address).toHaveCount(0)

  await menu.click()
  const back = saved('taskAssignedEmail')
  await page.getByTestId('pref-channel-taskAssigned-email').click()
  expect((await back).ok()).toBeTruthy()
  await page.keyboard.press('Escape')
  await expect(address).toBeVisible()

  const prefs = (await (await page.request.get('/api/notifications/preferences', { maxRetries: 1 })).json()).data
  expect(prefs).toMatchObject({ taskAssignedEmail: true, taskAssignedPush: true, taskDueReminders: false })
})
