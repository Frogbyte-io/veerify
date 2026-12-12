import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { addDays, mondayOf, todayInZone } from '../../lib/task-timeline'
import { loginViaProgrammaticPage } from './helpers/auth'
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
 * Timeline (Stage 04B): start and due dates on the task page, bars on the project timeline, dragging a bar and
 * its edge, scheduling an undated task by dropping it on a day, a saved timeline view, and the timeline on My
 * tasks. One project with Tasks on in this file's own workspace; the tests share it and run serially.
 */
const RUN = Date.now()
const SLUG = `e2e-timeline-${RUN}`
/** Pixels per day on the week scale (`TIMELINE_DAY_WIDTH.week`). */
const WEEK_DAY = 56

// The timeline opens on the current week (the browser's timezone, the same machine as this test).
const MONDAY = mondayOf(todayInZone())
const day = (offset: number) => addDays(MONDAY, offset)

let projectId = ''
let datedKey = ''
let datedId = ''
let undatedKey = ''
let undatedId = ''

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

// This file's own user and workspace: spec files run in parallel and must not share a user's active workspace.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'timeline')
})
// Wide enough for two weeks of days and the Unscheduled list side by side.
test.use({ viewport: { width: 1680, height: 1000 } })

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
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

async function storedDates(request: APIRequestContext, key: string) {
  const response = await request.get(`/api/tasks/projects/${projectId}/${key}`, { maxRetries: 1 })
  expect(response.ok(), await response.text()).toBeTruthy()
  const { startDate, dueDate } = (await response.json()).data
  return { startDate, dueDate }
}

/** Presses at the middle of `from`, moves `dx` pixels in small steps (or onto `to`), and releases. */
async function drag(page: Page, from: Locator, target: { dx: number } | { to: Locator }) {
  const box = await from.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width / 2
  const y = box!.y + box!.height / 2
  let endX = x
  let endY = y
  if ('dx' in target) endX = x + target.dx
  else {
    const toBox = await target.to.boundingBox()
    expect(toBox).not.toBeNull()
    endX = toBox!.x + toBox!.width / 2
    endY = toBox!.y + toBox!.height / 2
  }
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(endX, endY, { steps: 12 })
  await page.mouse.up()
}

async function openTimeline(page: Page) {
  await openProjectTasks(page, projectId, { layout: 'timeline' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('task-timeline')).toBeVisible({ timeout: PAGE_LOAD })
}

test.afterAll(async () => {
  if (!owner) return
  // Hard deletes: this file's workspaces (projects, tasks, views, inbox rows) and users (personal tasks too).
  await cleanupTasksTestUsers({
    organizationIds: [...(await testUserOrganizationIds(owner.userId))],
    userIds: [owner.userId],
  })
})

test('dates set on the task page show as a bar on the timeline', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, owner)
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Timeline ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await login(page)
  const dated = await createTask(page.request, { title: `Dated ${RUN}` })
  const undated = await createTask(page.request, { title: `Undated ${RUN}` })
  datedKey = dated.key
  datedId = dated.id
  undatedKey = undated.key
  undatedId = undated.id

  await page.goto(`/tasks/${datedKey}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-start-date')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-start-date')).toHaveValue('')
  let saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(projectId))
  await page.getByTestId('task-start-date').fill(day(1))
  expect((await saved).ok()).toBeTruthy()
  saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(projectId))
  await page.getByTestId('task-due-date').fill(day(2))
  expect((await saved).ok()).toBeTruthy()
  expect(await storedDates(page.request, datedKey)).toEqual({ startDate: day(1), dueDate: day(2) })

  // A due date before the start is refused and the field shows the stored date again.
  saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(projectId))
  await page.getByTestId('task-due-date').fill(day(0))
  expect((await saved).status()).toBe(400)
  await expect(page.getByTestId('task-due-date')).toHaveValue(day(2))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-start-date')).toHaveValue(day(1), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-due-date')).toHaveValue(day(2))

  await openProjectTasks(page, projectId)
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-layout-timeline').click()
  await expect(page).toHaveURL(/layout=timeline/)
  const bar = page.getByTestId(`task-timeline-bar-${datedKey}`)
  await expect(bar).toBeVisible({ timeout: PAGE_LOAD })
  await expect(bar).toHaveAttribute('data-start', day(1))
  await expect(bar).toHaveAttribute('data-due', day(2))
  await expect(page.getByTestId('task-timeline-lane-epic:none')).toBeVisible()
  // Two days wide, starting on Tuesday's column.
  const barBox = (await bar.boundingBox())!
  const tuesday = (await page.getByTestId(`task-timeline-day-${day(1)}`).boundingBox())!
  expect(Math.abs(barBox.x - tuesday.x)).toBeLessThan(6)
  expect(Math.abs(barBox.width - 2 * WEEK_DAY)).toBeLessThan(8)
  await expect(page.getByTestId(`task-timeline-unscheduled-${undatedKey}`)).toBeVisible()
  await expect(page.getByTestId(`task-timeline-unscheduled-${datedKey}`)).toHaveCount(0)
})

test('dragging a bar moves both dates and persists', async ({ page }) => {
  await login(page)
  await openTimeline(page)
  const bar = page.getByTestId(`task-timeline-bar-${datedKey}`)
  await expect(bar).toHaveAttribute('data-start', day(1), { timeout: PAGE_LOAD })
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(datedId))
  await drag(page, bar, { dx: 2 * WEEK_DAY })
  const response = await saved
  expect(response.ok(), await response.text()).toBeTruthy()
  expect(response.request().postDataJSON()).toEqual({ startDate: day(3), dueDate: day(4) })
  await expect(bar).toHaveAttribute('data-start', day(3))
  await expect(bar).toHaveAttribute('data-due', day(4))

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-timeline-bar-${datedKey}`)).toHaveAttribute('data-start', day(3), {
    timeout: PAGE_LOAD,
  })
  expect(await storedDates(page.request, datedKey)).toEqual({ startDate: day(3), dueDate: day(4) })
})

test('dragging the right edge changes only the due date', async ({ page }) => {
  await login(page)
  await openTimeline(page)
  const bar = page.getByTestId(`task-timeline-bar-${datedKey}`)
  await expect(bar).toHaveAttribute('data-due', day(4), { timeout: PAGE_LOAD })
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(datedId))
  await drag(page, page.getByTestId(`task-timeline-bar-${datedKey}-end`), { dx: WEEK_DAY })
  const response = await saved
  expect(response.ok()).toBeTruthy()
  expect(response.request().postDataJSON()).toEqual({ dueDate: day(5) })
  await expect(bar).toHaveAttribute('data-start', day(3))
  await expect(bar).toHaveAttribute('data-due', day(5))
  expect(await storedDates(page.request, datedKey)).toEqual({ startDate: day(3), dueDate: day(5) })

  // The left edge never passes the right one: dragged far right it stops on the due date.
  const again = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(datedId))
  await drag(page, page.getByTestId(`task-timeline-bar-${datedKey}-start`), { dx: 5 * WEEK_DAY })
  const second = await again
  expect(second.ok()).toBeTruthy()
  expect(second.request().postDataJSON()).toEqual({ startDate: day(5) })
  await expect(bar).toHaveAttribute('data-start', day(5))
  expect(await storedDates(page.request, datedKey)).toEqual({ startDate: day(5), dueDate: day(5) })
})

test('dropping an undated task on a day schedules it there', async ({ page }) => {
  await login(page)
  await openTimeline(page)
  const row = page.getByTestId(`task-timeline-unscheduled-${undatedKey}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(undatedId))
  await drag(page, row, { to: page.getByTestId(`task-timeline-day-${day(2)}`) })
  expect((await saved).ok()).toBeTruthy()
  const bar = page.getByTestId(`task-timeline-bar-${undatedKey}`)
  await expect(bar).toHaveAttribute('data-start', day(2))
  await expect(bar).toHaveAttribute('data-due', day(2))
  await expect(row).toHaveCount(0)
  expect(await storedDates(page.request, undatedKey)).toEqual({ startDate: day(2), dueDate: day(2) })
})

test('a saved timeline view reopens on the timeline with its scale', async ({ page }) => {
  await login(page)
  await openTimeline(page)
  await page.getByTestId('task-timeline-scale-month').click()
  await expect(page).toHaveURL(/scale=month/)
  await expect(page.getByTestId('task-timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('task-timeline-lanes').selectOption('assignee')
  await expect(page.getByTestId('task-timeline-lane-assignee:none')).toBeVisible()

  await page.getByTestId('tasks-save-view').click()
  await expect(page.getByTestId('task-view-dialog')).toBeVisible()
  await page.getByTestId('task-view-new-name').fill(`Timeline ${RUN}`)
  await page.getByTestId('task-view-new-save').click()
  await expect(page.getByTestId('task-view-dialog')).toBeHidden()
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBeTruthy()
  const viewId = new URL(page.url()).searchParams.get('view') as string
  // The saved view is the whole setup: the URL names only the view.
  await expect.poll(() => Object.fromEntries(new URL(page.url()).searchParams.entries())).toEqual({ view: viewId })
  const stored = await page.request.get(`/api/tasks/views/${viewId}`, { maxRetries: 1 })
  expect((await stored.json()).data.config).toMatchObject({
    layout: 'timeline',
    timeline: { scale: 'month', lanes: 'assignee' },
  })

  await page.getByTestId('task-view-all').click()
  await expect(page.getByTestId('task-groups')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId(`task-view-${viewId}`).click()
  await expect(page.getByTestId('task-timeline')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('task-timeline-lanes')).toHaveValue('assignee')

  await page.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-timeline')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId(`task-timeline-bar-${datedKey}`)).toBeVisible()

  // Reset clears the filter change only; the view's timeline scale and lanes stay.
  await chooseTaskChip(page, 'type', 'Bug')
  await expect(page).toHaveURL(/type=bug/)
  await page.getByTestId('tasks-reset-view').click()
  await expect(page).not.toHaveURL(/type=bug/)
  await expect(page.getByTestId('task-timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('task-timeline-lanes')).toHaveValue('assignee')
})

test('My tasks shows the timeline; filtered to one project, rows are by epic', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks/mine?assignee=anyone&project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${datedKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-layout-timeline').click()
  await expect(page).toHaveURL(/layout=timeline/)
  await expect(page.getByTestId(`task-timeline-bar-${datedKey}`)).toHaveAttribute('data-start', day(5))
  // One project in view: rows by epic (a project row would be the only one).
  await expect(page.getByTestId('task-timeline-lane-epic:none')).toBeVisible()
  // Writes go to the task's own project from here too.
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(datedId))
  await drag(page, page.getByTestId(`task-timeline-bar-${datedKey}`), { dx: -WEEK_DAY })
  expect((await saved).ok()).toBeTruthy()
  await expect(page.getByTestId(`task-timeline-bar-${datedKey}`)).toHaveAttribute('data-start', day(4))
  expect(await storedDates(page.request, datedKey)).toEqual({ startDate: day(4), dueDate: day(4) })
})
