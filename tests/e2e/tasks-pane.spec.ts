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
 * #230 Stage A on a wide window: the task pane is docked next to the list, a click anywhere on a row shows the task
 * there, ↑ ↓ move the selection, Choose fields… hides parts, the edge resizes it (compact when narrow), and with the
 * pane hidden the rows show Done and Assign and open the task in the sheet.
 */
const RUN = Date.now()
const SLUG = `e2e-pane-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })
test.use({ viewport: { width: 1600, height: 900 } })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'pane')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E Pane ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function openList(page: Page) {
  // Sorted by key so the order is known: the first task first.
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&group=none&sort=key`, {
    waitUntil: 'domcontentloaded',
  })
}

test('the docked pane: a row click selects, arrow keys move, fields can be switched off', async ({ page }) => {
  await login(page)
  const first = await createTask(page.request, { title: `First ${RUN}`, assigneeIds: [owner.userId] })
  const second = await createTask(page.request, { title: `Second ${RUN}`, priority: 'high' })
  await openList(page)

  const pane = page.getByTestId('tasks-pane')
  await expect(pane).toBeVisible({ timeout: PAGE_LOAD })
  await expect(pane.getByTestId('task-detail-empty')).toBeVisible()

  // The assignee is on the left of the row, and Done / Assign wait in the pane.
  const firstRow = page.getByTestId(`task-row-${first.key}`)
  await expect(firstRow.getByTestId(`task-row-assignees-${first.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-unassigned-${second.key}`)).toBeVisible()
  await expect(firstRow.getByTestId(`task-hover-done-${first.key}`)).toHaveCount(0)

  // A click on the row's meta line (not the title) selects it.
  await firstRow.getByText(first.key, { exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`[?&]task=${first.key}`))
  await expect(pane.getByTestId('task-detail-title')).toContainText(`First ${RUN}`, { timeout: PAGE_LOAD })

  // ↓ selects the next task.
  await page.keyboard.press('ArrowDown')
  await expect(page).toHaveURL(new RegExp(`[?&]task=${second.key}`))
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Second ${RUN}`, { timeout: PAGE_LOAD })
  await page.keyboard.press('k')
  await expect(page).toHaveURL(new RegExp(`[?&]task=${first.key}`))

  // Choose fields…: Priority off, and it stays off after a reload.
  await pane.getByTestId('task-detail-menu').click()
  await page.getByTestId('task-detail-choose-fields').click()
  await pane.getByTestId('task-pane-part-priority').click()
  await pane.getByTestId('task-detail-customize-done').click()
  await expect(pane.getByTestId('task-detail-priority')).toHaveCount(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(pane.getByTestId('task-detail-title')).toContainText(`First ${RUN}`, { timeout: PAGE_LOAD })
  await expect(pane.getByTestId('task-detail-status')).toBeVisible()
  await expect(pane.getByTestId('task-detail-priority')).toHaveCount(0)

  // Clearing the selection leaves the pane in place, empty.
  await pane.getByTestId('task-detail-close').click()
  await expect(pane.getByTestId('task-detail-empty')).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBeNull()

  // The task shown is deleted elsewhere: the pane says so instead of keeping it.
  await page.getByTestId(`task-row-${second.key}`).getByText(second.key, { exact: true }).click()
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Second ${RUN}`, { timeout: PAGE_LOAD })
  const deleted = await page.request.delete(`/api/tasks/projects/${projectId}/${second.id}`)
  expect(deleted.ok(), await deleted.text()).toBeTruthy()
  await expect(pane.getByTestId('task-detail-error')).toBeVisible({ timeout: PAGE_LOAD })
})

test('the pane narrows to compact from its edge, and hidden it gives rows Done and Assign', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Narrow ${RUN}` })
  await openList(page)
  const pane = page.getByTestId('tasks-pane')
  await page.getByTestId(`task-row-${task.key}`).getByText(task.key, { exact: true }).click()
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Narrow ${RUN}`, { timeout: PAGE_LOAD })

  // → narrows the pane from its edge until it turns compact.
  const edge = page.getByTestId('tasks-pane-resize')
  await edge.focus()
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight')
  await expect(pane.getByTestId('task-detail-compact')).toBeVisible()
  await edge.dblclick()
  await expect(pane.getByTestId('task-detail-compact')).toHaveCount(0)

  // Hidden: rows show Done and Assign, and a click opens the task in the sheet.
  await page.getByTestId('tasks-pane-toggle').click()
  await expect(pane).toHaveCount(0)
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row.getByTestId(`task-hover-done-${task.key}`)).toBeVisible()
  await expect(row.getByTestId(`task-assign-${task.key}`)).toBeVisible()
  await row.getByText(task.key, { exact: true }).click()
  await expect(page.getByTestId('task-detail-panel')).toBeVisible()
  await expect(page.getByTestId('task-detail-title')).toContainText(`Narrow ${RUN}`, { timeout: PAGE_LOAD })
  await page.getByTestId('task-detail-close').click()
  await expect(page.getByTestId('task-detail-panel')).toBeHidden()
  // A double-click still opens the modal (the sheet waits it out), and so does Enter on the title link.
  await row.getByText(task.key, { exact: true }).dblclick()
  await expect(page.getByTestId('task-modal')).toBeVisible()
  await expect(page.getByTestId('task-detail-panel')).toBeHidden()
  await page.getByTestId('task-modal-close').click()
  await expect(page.getByTestId('task-modal')).toBeHidden()
  // Closed, the task stays selected: without the pane, in the sheet.
  await page.getByTestId('task-detail-close').click()
  await expect(page.getByTestId('task-detail-panel')).toBeHidden()
  // A slow double-click: the sheet is already open when the second click lands on it.
  const spot = (await row.getByText(task.key, { exact: true }).boundingBox())!
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2)
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.key}`))
  await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2)
  await expect(page.getByTestId('task-modal')).toBeVisible()
  await page.getByTestId('task-modal-close').click()
  await page.getByTestId('task-detail-close').click()
  await expect(page.getByTestId('task-detail-panel')).toBeHidden()
  await row.getByTestId(`task-row-link-${task.key}`).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('task-modal')).toBeVisible()
  await page.getByTestId('task-modal-close').click()
  await page.getByTestId('task-detail-close').click()
  await page.getByTestId('tasks-pane-toggle').click()
  await expect(pane).toBeVisible()
})

test('an unsent comment survives Choose fields… and the compact width', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Draft ${RUN}` })
  await openList(page)
  const pane = page.getByTestId('tasks-pane')
  await page.getByTestId(`task-row-${task.key}`).getByText(task.key, { exact: true }).click()
  const input = pane.getByTestId('task-comment-input')
  await input.fill('Half a thought')

  await pane.getByTestId('task-detail-menu').click()
  await page.getByTestId('task-detail-choose-fields').click()
  await pane.getByTestId('task-detail-customize-done').click()
  await expect(input).toHaveValue('Half a thought')

  const edge = page.getByTestId('tasks-pane-resize')
  await edge.focus()
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight')
  await expect(pane.getByTestId('task-detail-compact')).toBeVisible()
  await expect(input).toHaveCount(0)
  await edge.dblclick()
  await expect(input).toHaveValue('Half a thought')
  // It can still be sent.
  await pane.getByTestId('task-comment-submit').click()
  await expect(pane.getByTestId('task-comments')).toContainText('Half a thought', { timeout: PAGE_LOAD })
  await expect(input).toHaveValue('')
})

test('a task restored while Retry is on its way shows again', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Restored ${RUN}` })
  await openList(page)
  const pane = page.getByTestId('tasks-pane')
  await page.getByTestId(`task-row-${task.key}`).getByText(task.key, { exact: true }).click()
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Restored ${RUN}`, { timeout: PAGE_LOAD })
  const api = `/api/tasks/projects/${projectId}/${task.id}`
  expect((await page.request.delete(api)).ok()).toBeTruthy()
  const error = pane.getByTestId('task-detail-error')
  await expect(error).toBeVisible({ timeout: PAGE_LOAD })

  // Retry's answer (404) is held back until the task is restored and the pane has read it again.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let first = true
  const isTask = (url: URL) => url.pathname === api || url.pathname === `/api/tasks/projects/${projectId}/${task.key}`
  await page.route(isTask, async (route) => {
    if (route.request().method() !== 'GET' || !first) return route.continue()
    first = false
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  const retried = page.waitForRequest((request) => isTask(new URL(request.url())))
  await error.getByRole('button').click()
  const retry = await retried
  expect((await page.request.post(`${api}/restore`)).ok()).toBeTruthy()
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Restored ${RUN}`, { timeout: PAGE_LOAD })
  release()
  expect((await retry.response())?.status()).toBe(404)
  await retry.response().then((response) => response?.finished())
  await expect(pane.getByTestId('task-detail-title')).toContainText(`Restored ${RUN}`)
  await expect(error).toBeHidden()
})

test('double-click opens the whole task in the large modal; arrow keys step and closing keeps the selection', async ({
  page,
}) => {
  await login(page)
  const one = await createTask(page.request, { title: `Modal one ${RUN}` })
  const two = await createTask(page.request, { title: `Modal two ${RUN}` })
  await openList(page)
  const row = page.getByTestId(`task-row-${one.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })

  await row.getByText(one.key, { exact: true }).dblclick()
  const modal = page.getByTestId('task-modal')
  await expect(modal).toBeVisible()
  await expect(page).toHaveURL(/[?&]full=1/)
  // The whole task page, editable, inside the modal.
  await expect(modal.getByTestId('task-title')).toHaveValue(`Modal one ${RUN}`, { timeout: PAGE_LOAD })
  // Measured once the dialog's opening animation has finished, rounded to whole pixels.
  await modal.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)))
  const where = async () => {
    const box = await modal.getByTestId('task-modal-previous').boundingBox()
    return box && { x: Math.round(box.x), y: Math.round(box.y) }
  }
  const previous = await where()

  // ↓ steps to the next task of the list; the step buttons stay where they were.
  await modal.getByTestId('task-modal-key').click()
  await page.keyboard.press('ArrowDown')
  await expect(modal.getByTestId('task-modal-key')).toHaveText(two.key)
  await expect(modal.getByTestId('task-title')).toHaveValue(`Modal two ${RUN}`, { timeout: PAGE_LOAD })
  expect(await where()).toEqual(previous)

  // An edit in the modal shows in the list once it closes; the pane keeps the task selected.
  const saved = page.waitForResponse((r) => r.url().includes(`/${two.id}`) && r.request().method() === 'PATCH')
  await modal.getByTestId('task-title').fill(`Modal two renamed ${RUN}`)
  await modal.getByTestId('task-title').press('Enter')
  expect((await saved).ok()).toBeTruthy()
  await modal.getByTestId('task-modal-close').click()
  await expect(modal).toBeHidden()
  await expect(page).not.toHaveURL(/[?&]full=1/)
  await expect(page).toHaveURL(new RegExp(`[?&]task=${two.key}`))
  await expect(page.getByTestId(`task-row-${two.key}`)).toContainText(`Modal two renamed ${RUN}`, {
    timeout: PAGE_LOAD,
  })
  await expect(page.getByTestId('tasks-pane').getByTestId('task-detail-title')).toContainText(
    `Modal two renamed ${RUN}`
  )
})
