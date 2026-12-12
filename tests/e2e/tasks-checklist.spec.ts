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
 * Stage 12B: a task's checklist in the docked pane (add, tick, edit, reorder with the keyboard, delete) with `n/m` on
 * the row and the board card; on a phone, the same in the full-screen task.
 */
const RUN = Date.now()
const SLUG = `e2e-checklist-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'checklist')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E Checklist ${RUN}`, slug: SLUG } })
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

async function itemTexts(page: Page) {
  return page.getByTestId('task-checklist').locator('[data-testid^="task-checklist-text-"]').allTextContents()
}

test.describe('on a wide window', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('the task panel: add, tick, edit, reorder and delete items; the row and card show n/m', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Board revision ${RUN}`, status: 'todo' })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list&group=none&task=${task.key}`, {
      waitUntil: 'domcontentloaded',
    })
    // 1280 px with the views column leaves no room to dock: the task opens in the side sheet.
    const pane = page.getByTestId('task-detail-panel')
    const checklist = pane.getByTestId('task-checklist')
    await expect(checklist).toBeVisible({ timeout: PAGE_LOAD })
    // After the description and the fields (12A decision 18: the description comes first, under the title).
    const checklistBox = await checklist.boundingBox()
    const descriptionBox = await pane.getByText('No description.').boundingBox()
    expect(checklistBox!.y).toBeGreaterThan(descriptionBox!.y)

    const add = checklist.getByTestId('task-checklist-add')
    for (const text of ['Order parts', 'Update BOM', 'Upload files']) {
      await add.fill(text)
      await add.press('Enter')
      await expect(checklist.getByText(text, { exact: true })).toBeVisible({ timeout: PAGE_LOAD })
    }
    await expect(add).toBeFocused()
    const row = page.getByTestId(`task-row-${task.key}`)
    await expect(row.getByTestId('task-checklist-chip')).toHaveText('0/3', { timeout: PAGE_LOAD })

    // Tick the first.
    await checklist.getByTestId('task-checklist-check-0').click()
    await expect(checklist.getByTestId('task-checklist-progress')).toContainText('1/3')
    await expect(row.getByTestId('task-checklist-chip')).toHaveText('1/3', { timeout: PAGE_LOAD })

    // Edit the second.
    await checklist.getByTestId('task-checklist-text-1').click()
    const edit = checklist.getByTestId('task-checklist-edit-input')
    await edit.fill('Update the BOM')
    await edit.press('Enter')
    await expect(checklist.getByTestId('task-checklist-text-1')).toHaveText('Update the BOM')

    // Alt+↑ moves the third item up.
    await checklist.getByTestId('task-checklist-check-2').focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => itemTexts(page)).toEqual(['Order parts', 'Upload files', 'Update the BOM'])

    // Delete the last.
    await checklist.getByTestId('task-checklist-item-2').hover()
    await checklist.getByTestId('task-checklist-delete-2').click()
    await expect.poll(() => itemTexts(page)).toEqual(['Order parts', 'Upload files'])
    await expect(row.getByTestId('task-checklist-chip')).toHaveText('1/2', { timeout: PAGE_LOAD })

    // Everything was saved: a fresh read shows the same, and so does the board card.
    // The chip can update when an earlier write lands, before the delete has: poll until it is saved.
    await expect
      .poll(async () => {
        const saved = await page.request.get(`/api/tasks/projects/${projectId}/${task.key}/checklist`)
        return ((await saved.json()).data as { text: string; done: boolean }[]).map((item) => [item.text, item.done])
      })
      .toEqual([
        ['Order parts', true],
        ['Upload files', false],
      ])
    await page.goto(`/tasks?view=all&project=${projectId}&layout=board`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`task-card-${task.key}`).getByTestId('task-checklist-chip')).toHaveText('1/2', {
      timeout: PAGE_LOAD,
    })

    // The activity on the task page says what happened.
    await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-checklist')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByText('ticked "Order parts"')).toBeVisible({ timeout: PAGE_LOAD })
  })

  test('pasting several lines adds one item per line', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Paste ${RUN}`, status: 'todo' })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list&group=none&task=${task.key}`, {
      waitUntil: 'domcontentloaded',
    })
    const add = page.getByTestId('task-detail-panel').getByTestId('task-checklist-add')
    await expect(add).toBeVisible({ timeout: PAGE_LOAD })
    await add.evaluate((input) => {
      const data = new DataTransfer()
      data.setData('text', '- [ ] Step one\n- [x] Step two\n')
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect.poll(() => itemTexts(page), { timeout: PAGE_LOAD }).toEqual(['Step one', 'Step two'])
    await expect(page.getByTestId(`task-row-${task.key}`).getByTestId('task-checklist-chip')).toHaveText('1/2', {
      timeout: PAGE_LOAD,
    })
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the full-screen task: add and tick; the row shows n/m', async ({ page }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Phone checklist ${RUN}`, status: 'todo' })
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
    const row = page.getByTestId(`task-row-${task.key}`)
    await expect(row).toBeVisible({ timeout: PAGE_LOAD })
    await row.getByRole('link', { name: `Phone checklist ${RUN}` }).tap()
    const panel = page.getByTestId('task-detail-panel')
    const checklist = panel.getByTestId('task-checklist')
    await expect(checklist).toBeVisible({ timeout: PAGE_LOAD })
    const add = checklist.getByTestId('task-checklist-add')
    await add.tap()
    await add.fill('Charge the battery')
    await add.press('Enter')
    await expect(checklist.getByTestId('task-checklist-text-0')).toHaveText('Charge the battery', {
      timeout: PAGE_LOAD,
    })
    await checklist.getByTestId('task-checklist-check-0').tap()
    await expect(checklist.getByTestId('task-checklist-progress')).toContainText('1/1')
    // The delete button is visible without hover on phones.
    await expect(checklist.getByTestId('task-checklist-delete-0')).toBeVisible()
    await page.getByTestId('task-detail-close').tap()
    await expect(row.getByTestId('task-checklist-chip')).toHaveText('1/1', { timeout: PAGE_LOAD })
  })
})
