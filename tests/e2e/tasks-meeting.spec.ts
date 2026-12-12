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
 * Stage 12H: the weekly meeting, started from the meeting card or the header button. Each step's decisions are
 * written to the tasks at once, Undo reverts them, the new tasks can go to the sort board, and Finish keeps the recap
 * in the history. Phones get one step per screen.
 */
const RUN = Date.now()

let owner: TasksTestUser
const projects: Record<string, string> = {}

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'meeting')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function loginWithProject(page: Page, label: string): Promise<string> {
  await loginViaProgrammaticPage(page, owner)
  if (!projects[label]) {
    const slug = `e2e-meet-${label}-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Meet ${label} ${RUN}`, slug } })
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
  return (await response.json()).data as {
    status: string
    priority: string
    dueDate: string | null
    assignees: { id: string }[]
  }
}

test('desktop: card decisions, the sort board, undo and the recap', async ({ page }) => {
  const projectId = await loginWithProject(page, 'desk')
  const settings = await page.request.put(`/api/tasks/projects/${projectId}/meeting`, {
    data: { name: 'Acme weekly', weekday: 1, time: '09:00', timeZone: 'UTC' },
  })
  expect(settings.ok(), await settings.text()).toBeTruthy()
  const win = await createTask(page.request, projectId, { title: 'Ship the release notes', status: 'done' })
  const late = await createTask(page.request, projectId, { title: 'Order the parts', dueDate: '2020-01-01' })
  const open = await createTask(page.request, projectId, { title: 'Check the invoice', status: 'todo' })
  const newA = await createTask(page.request, projectId, { title: 'Draft the newsletter' })
  const newB = await createTask(page.request, projectId, { title: 'Book the venue' })
  const newC = await createTask(page.request, projectId, { title: 'Update the price list' })

  await page.goto(`/tasks?view=all&project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('tasks-sidebar').getByTestId('task-meeting-card')
  await expect(card.getByTestId('task-meeting-card-name')).toHaveText('Acme weekly', { timeout: PAGE_LOAD })
  await expect(card.getByTestId('task-meeting-card-when')).toContainText('items to go through')
  await card.getByTestId('task-meeting-card-start').click()

  const meeting = page.getByTestId('task-meeting')
  await expect(meeting.getByTestId('task-meeting-title')).toHaveText('Acme weekly')
  await expect(meeting.getByTestId('task-meeting-wins')).toContainText(win.key)
  await page.keyboard.press('ArrowRight')

  // Stuck: the overdue task gets a new date.
  await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Stuck or slow')
  await expect(meeting.getByTestId(`task-meeting-card-${late.key}`)).toContainText('Overdue')
  await page.keyboard.press('2')
  await meeting.getByTestId('task-meeting-pick-date').locator('input').fill('2099-03-01')
  await meeting.getByTestId('task-meeting-pick-date').getByRole('button', { name: 'Set date' }).click()
  await expect(meeting.getByTestId('task-meeting-step-done')).toBeVisible()
  await expect.poll(async () => (await stored(page.request, projectId, late.id)).dueDate).toBe('2099-03-01')
  await page.keyboard.press('ArrowRight')

  // Ready, nobody on it: nobody worked on anything like it yet, so 1 asks who; the owner takes it.
  await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Ready, nobody on it')
  await expect(meeting.getByTestId(`task-meeting-card-${open.key}`)).toBeVisible()
  await expect(meeting.getByTestId('task-meeting-option-person')).toContainText('Choose who')
  await page.keyboard.press('1')
  await meeting.getByTestId('task-meeting-person').selectOption(owner.userId)
  await meeting.getByTestId('task-meeting-person-save').click()
  await expect.poll(async () => (await stored(page.request, projectId, open.id)).assignees.length).toBe(1)
  await expect(meeting.getByTestId('task-meeting-progress')).toContainText('2/5 cards')
  await page.keyboard.press('ArrowRight')

  // New this week: one card by hand (newest first), the other two on the sort board.
  await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('New this week')
  await expect(meeting.getByTestId(`task-meeting-card-${newC.key}`)).toBeVisible()
  await meeting.getByTestId('task-meeting-new-priority-high').click()
  await meeting.getByTestId('task-meeting-new-start-now').click()
  await meeting.getByTestId('task-meeting-new-save').click()
  await expect.poll(async () => (await stored(page.request, projectId, newC.id)).status).toBe('todo')
  await expect(meeting.getByTestId(`task-meeting-card-${newB.key}`)).toBeVisible()
  await meeting.getByTestId('task-meeting-sort').click()

  const sort = page.getByTestId('task-sort')
  await expect(sort.getByTestId('task-sort-title')).toContainText('Sort 2 new')
  await page.keyboard.press('2')
  await page.keyboard.press('4')
  await sort.getByTestId('task-sort-next').click()
  await sort.getByTestId('task-sort-next').click()
  await sort.getByTestId('task-sort-next').click()
  await sort.getByTestId('task-sort-apply').click()
  await expect(sort).toBeHidden()
  await expect(meeting.getByTestId('task-meeting-progress')).toContainText('5/5 cards')
  const priorities = async () =>
    [
      (await stored(page.request, projectId, newA.id)).priority,
      (await stored(page.request, projectId, newB.id)).priority,
    ]
      .sort()
      .join(',')
  await expect.poll(priorities).toBe('high,low')

  // Z undoes the last decision: the sort.
  await page.keyboard.press('z')
  await expect.poll(priorities).toBe('none,none')
  await expect(meeting.getByTestId('task-meeting-progress')).toContainText('3/5 cards')

  // Recap and finish.
  await meeting.getByTestId('task-meeting-end').click()
  await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Recap')
  await expect(meeting.getByTestId('task-meeting-recap')).toContainText(open.key)
  await meeting.getByTestId('task-meeting-finish').click()
  await expect(meeting.getByTestId('task-meeting-ended')).toBeVisible()
  await meeting.getByTestId('task-meeting-close').click()
  await expect(meeting).toBeHidden()

  await page.goto(`/tasks/meetings?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('meeting-recap')).toContainText(late.key, { timeout: PAGE_LOAD })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('one step per screen; Leave keeps the meeting open to join again', async ({ page }) => {
    const projectId = await loginWithProject(page, 'phone')
    const open = await createTask(page.request, projectId, { title: 'Call the landlord', status: 'todo' })

    await page.goto(`/tasks?view=all&project=${projectId}`, { waitUntil: 'domcontentloaded' })
    // The header has no room for Meeting on phones: the card in the views sheet starts it.
    await expect(page.getByTestId('tasks-sort-count')).toHaveText('1', { timeout: PAGE_LOAD })
    await expect(page.getByTestId('tasks-meeting')).toBeHidden()
    await page.getByTestId('tasks-view-title').tap()
    const sheetCard = page.getByTestId('tasks-views-sheet').getByTestId('task-meeting-card')
    await sheetCard.getByTestId('task-meeting-card-start').tap()
    const meeting = page.getByTestId('task-meeting')
    await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Done since last meeting')
    await expect(meeting.getByRole('navigation', { name: 'Agenda' })).toBeHidden()

    await meeting.getByTestId('task-meeting-next').tap()
    await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Stuck or slow')
    await meeting.getByTestId('task-meeting-next').tap()
    await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Ready, nobody on it')
    await meeting.getByTestId('task-meeting-option-not_now').tap()
    await expect(meeting.getByTestId('task-meeting-step-done')).toBeVisible()

    await meeting.getByTestId('task-meeting-log-toggle').tap()
    await expect(meeting.getByTestId('task-meeting-log')).toContainText(`${open.key}: not now`)
    await meeting.getByTestId('task-meeting-close').tap()
    await expect(meeting).toBeHidden()

    // The meeting is still open: the card (in the views sheet) offers Join, which resumes it.
    await page.getByTestId('tasks-view-title').tap()
    await expect(sheetCard.getByTestId('task-meeting-card-start')).toContainText('Join')
    await sheetCard.getByTestId('task-meeting-card-start').tap()
    await expect(meeting.getByTestId('task-meeting-step-title')).toHaveText('Missing tasks')
  })
})

test('desktop: the workspace can hide Sort and the meeting', async ({ page }) => {
  const projectId = await loginWithProject(page, 'switch')
  const task = await createTask(page.request, projectId, { title: 'Sort me later' })
  await page.goto(`/tasks?view=all&project=${projectId}&layout=board`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-sort-banner')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-meeting')).toBeVisible()

  // Workspace settings → General → Tasks planning: both off.
  await page.goto('/workspace?tab=general', { waitUntil: 'domcontentloaded' })
  const section = page.getByTestId('workspace-task-planning')
  await expect(section).toBeVisible({ timeout: PAGE_LOAD })
  const org = (await (await page.request.get('/api/projects/active')).json()).data.organization.slug as string
  const saved = () =>
    page.waitForResponse((r) => r.url().endsWith(`/api/orgs/${org}`) && r.request().method() === 'PUT')
  try {
    let response = saved()
    await section.getByTestId('workspace-task-planning-sort').click()
    expect((await response).ok()).toBeTruthy()
    response = saved()
    await section.getByTestId('workspace-task-planning-meeting').click()
    expect((await response).ok()).toBeTruthy()
    await expect(section.getByTestId('workspace-task-planning-meeting')).toHaveAttribute('data-state', 'unchecked')

    // The Sort count read carries both switches: once it answered, nothing may show.
    const counted = page.waitForResponse((r) => r.url().includes(`/api/tasks/projects/${projectId}/sort?count=1`))
    await page.goto(`/tasks?view=all&project=${projectId}&layout=board`, { waitUntil: 'domcontentloaded' })
    expect((await counted).ok()).toBeTruthy()
    await expect(page.getByTestId(`task-card-${task.key}`)).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('tasks-sidebar').getByTestId('task-meeting-card')).toHaveCount(0)
    await expect(page.getByTestId('tasks-meeting')).toHaveCount(0)
    await expect(page.getByTestId('tasks-sort-banner')).toHaveCount(0)
    await expect(page.getByTestId('tasks-sort')).toHaveCount(0)
  } finally {
    // Back on for the other tests of this workspace, whatever happened above.
    const on = await page.request.put(`/api/orgs/${org}`, {
      data: { settings: { tasksSortEnabled: true, tasksMeetingEnabled: true } },
    })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
})
