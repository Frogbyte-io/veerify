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
 * Stage 12J: an epic opens like a task. The docked pane (from 1024px) and the phone sheet show its chips, progress
 * with the target-at-risk hint, tasks by state and comments; ⤢ opens the whole epic with its activity; the epic's own
 * page closes, reopens and deletes it.
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'epicpage')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-epicpage-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Epic page ${RUN}`, slug } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function post<T>(request: APIRequestContext, path: string, data: Record<string, unknown>): Promise<T> {
  const response = await request.post(`/api/tasks/projects/${projectId}${path}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as T
}

function daysFromNow(days: number) {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

type Ref = { id: string; key: string }

/** An epic due in five days with a done task, one in progress and one blocked by it. */
async function seedEpic(request: APIRequestContext, title: string) {
  const epic = await post<Ref>(request, '/epics', {
    title,
    description: 'What the epic is for.',
    targetDate: daysFromNow(5),
  })
  await post<Ref>(request, '', { title: `Done part ${RUN}`, status: 'done', epicId: epic.id })
  const first = await post<Ref>(request, '', { title: `First part ${RUN}`, status: 'in_progress', epicId: epic.id })
  const blocked = await post<Ref>(request, '', { title: `Blocked part ${RUN}`, status: 'todo', epicId: epic.id })
  const linked = await request.post('/api/tasks/dependencies', {
    data: { add: [{ task: blocked.key, needs: first.key }] },
  })
  expect(linked.ok(), await linked.text()).toBeTruthy()
  return { epic, first, blocked }
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('opens in the pane: chips save, progress warns, tasks group, comments post; ⤢ shows activity', async ({
    page,
  }) => {
    await login(page)
    const { epic, first, blocked } = await seedEpic(page.request, `Pane epic ${RUN}`)

    // The list filtered to the epic offers "Open epic".
    await page.goto(`/tasks?view=all&project=${projectId}&epic=${epic.id}&layout=list`, {
      waitUntil: 'domcontentloaded',
    })
    await page.getByTestId('tasks-open-epic').click({ timeout: PAGE_LOAD })
    const panel = page.getByTestId('epic-panel')
    await expect(panel.getByTestId('epic-panel-title')).toHaveText(`Pane epic ${RUN}`, { timeout: PAGE_LOAD })
    await expect(page).toHaveURL(new RegExp(`task=${epic.key}`))

    await expect(panel.getByTestId('epic-progress-text')).toHaveText('1 of 3 done')
    await expect(panel.getByTestId('epic-risk')).toHaveText(`Target at risk: ${blocked.key} needs 1 open task`)
    await expect(panel.getByTestId('epic-group-inProgress').getByTestId(`epic-task-${first.key}`)).toBeVisible()
    await expect(panel.getByTestId('epic-group-stuck').getByTestId(`epic-task-${blocked.key}`)).toContainText(
      `Needs ${first.key}`
    )
    // Done is collapsed until asked for.
    await expect(panel.getByTestId('epic-group-done').locator('[data-testid^="epic-task-"]')).toHaveCount(0)
    await panel.getByTestId('epic-done-toggle').click()
    await expect(panel.getByTestId('epic-group-done').locator('[data-testid^="epic-task-"]')).toHaveCount(1)

    // Lead: the empty chip opens the people picker.
    await panel.getByTestId('epic-chip-lead').click()
    await page.getByTestId(`epic-chip-lead-${owner.userId}`).click()
    await expect(panel.getByTestId('epic-chip-lead')).not.toHaveAttribute('data-empty', 'true')

    // A comment, pinned composer at the bottom.
    await page.getByTestId('task-comment-input').fill(`First thoughts ${RUN}`)
    await page.getByTestId('task-comment-submit').click()
    await expect(
      panel.locator('[data-testid^="task-comment-"]').filter({ hasText: `First thoughts ${RUN}` })
    ).toBeVisible()
    await expect(page.getByTestId('task-comment-internal')).toHaveCount(0)

    // A task row opens the task in the pane.
    await panel.getByTestId(`epic-task-${first.key}`).click()
    await expect(page).toHaveURL(new RegExp(`task=${first.key}`))
    await expect(page.getByTestId('task-detail-title')).toContainText(`First part ${RUN}`, { timeout: PAGE_LOAD })

    // Back to the epic, then ⤢: the whole epic with its activity.
    await page.goBack()
    await page.getByTestId('epic-panel').getByTestId('epic-panel-open-large').click({ timeout: PAGE_LOAD })
    const modal = page.getByTestId('task-modal')
    await expect(modal.getByTestId('epic-full')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(modal.getByTestId('epic-activity-lead')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(modal.getByTestId('epic-activity-created')).toBeVisible()
  })

  test('the full page closes, reopens and deletes the epic', async ({ page }) => {
    await login(page)
    const { epic } = await seedEpic(page.request, `Page epic ${RUN}`)
    await page.goto(`/tasks/epics/${epic.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
    const close = page.getByTestId('epic-full-close-epic')
    await expect(close).toHaveText(/Close epic/, { timeout: PAGE_LOAD })
    await close.click()
    await expect(close).toHaveText(/Reopen/)
    await expect(page.getByTestId('epic-chip-status')).toContainText('Closed')
    await expect(page.getByTestId('epic-activity-status')).toBeVisible()
    // Closed: no risk hint any more.
    await expect(page.getByTestId('epic-risk')).toHaveCount(0)
    await close.click()
    await expect(close).toHaveText(/Close epic/)

    // The title saves on Enter.
    await page.getByTestId('epic-title').fill(`Renamed epic ${RUN}`)
    await page.getByTestId('epic-title').press('Enter')
    await expect(page.getByTestId('epic-activity-title')).toBeVisible()

    await page.getByTestId('epic-delete').click()
    await page.getByTestId('epic-delete-confirm').click()
    await expect(page).toHaveURL(/\/tasks\/epics(\?|$)/)
    const gone = await page.request.get(`/api/tasks/projects/${projectId}/epics/${epic.id}`)
    expect(gone.status()).toBe(404)
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('an epic opens in the sheet with its chips and comments', async ({ page }) => {
    await login(page)
    const { epic } = await seedEpic(page.request, `Phone epic ${RUN}`)
    await post(page.request, `/epics/${epic.id}/comments`, { body: `From the phone ${RUN}` })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${epic.key}&taskProject=${projectId}`, {
      waitUntil: 'domcontentloaded',
    })
    const panel = page.getByTestId('epic-panel')
    await expect(panel.getByTestId('epic-panel-title')).toHaveText(`Phone epic ${RUN}`, { timeout: PAGE_LOAD })
    await expect(panel.getByTestId('epic-chips')).toBeVisible()
    await expect(panel.getByText(`From the phone ${RUN}`)).toBeVisible()
    // The sheet fits the screen: nothing wider than the viewport.
    const width = await panel.evaluate((el) => el.scrollWidth)
    expect(width).toBeLessThanOrEqual(390)
    await panel.getByTestId('epic-panel-close').click()
    await expect(page).not.toHaveURL(/task=/)
  })
})
