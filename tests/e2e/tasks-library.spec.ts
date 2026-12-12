import { expect, test, type Page } from '@playwright/test'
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
 * Stage 12F: the task library. Tasks settings → Library adds the example kit; New task ▾ From library adds a kit's
 * tasks to an epic with the variables filled and shows them as already there on reopening; ⋯ → Save to library; on a
 * phone, the library from the views sheet.
 */
const RUN = Date.now()
const SLUG = `e2e-library-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'library')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E Library ${RUN}`, slug: SLUG } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createEpic(page: Page, title: string) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}/epics`, { data: { title } })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function starterKitId(page: Page) {
  const response = await page.request.get('/api/tasks/library')
  const kit = (await response.json()).data.kits.find((item: { name: string }) => item.name.includes('example'))
  return kit.id as string
}

async function fillVariables(page: Page, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    await page.getByTestId(`task-library-var-${name}`).fill(value)
  }
}

test.describe('on a wide window', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('Tasks settings → Library adds the example kit', async ({ page }) => {
    await login(page)
    await page.goto(`/tasks/settings?project=${projectId}&tab=library`, { waitUntil: 'domcontentloaded' })
    const settings = page.getByTestId('task-library-settings')
    await expect(settings).toBeVisible({ timeout: PAGE_LOAD })
    await settings.getByTestId('task-library-starter').click()
    await expect(settings.getByTestId('task-library-kit-row-0')).toContainText('Board revision (example)', {
      timeout: PAGE_LOAD,
    })
    await expect(settings.getByTestId('task-library-blueprint-row-7')).toBeVisible()
    await expect(settings.getByTestId('task-library-starter')).toHaveCount(0)
  })

  test('From library adds a kit to an epic with the variables filled, then shows it as already there', async ({
    page,
  }) => {
    await login(page)
    const epic = await createEpic(page, `Rev B ${RUN}`)
    const kitId = await starterKitId(page)
    await page.goto(`/tasks?view=all&project=${projectId}&epic=${epic.id}&layout=list&group=none`, {
      waitUntil: 'domcontentloaded',
    })
    await page.getByTestId('tasks-new-menu').click()
    await page.getByTestId('tasks-new-from-library').click()
    const dialog = page.getByTestId('task-library-dialog')
    await expect(dialog).toBeVisible({ timeout: PAGE_LOAD })
    await expect(dialog.getByTestId('task-library-epic')).toHaveValue(epic.id)

    // The only kit is picked straight away.
    await expect(dialog.getByTestId(`task-library-kit-${kitId}`)).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByTestId('task-library-add')).toBeDisabled()
    await fillVariables(page, { product: 'Acme Sensor', rev: 'B', folder: 'Products/Acme' })
    await expect(dialog.getByTestId('task-library-preview')).toContainText('Review the schematic of Acme Sensor rev B')
    await expect(dialog.getByTestId('task-library-summary')).toContainText('8 tasks')
    await dialog.getByTestId('task-library-add').click()
    await expect(dialog).toBeHidden({ timeout: PAGE_LOAD })
    await expect(page.getByText('Create the BOM for Acme Sensor rev B')).toBeVisible({ timeout: PAGE_LOAD })

    // Reopened on the same epic: everything is already there, nothing to add; the values are remembered.
    await page.getByTestId('tasks-sidebar').getByTestId('tasks-nav-library').click()
    await expect(dialog).toBeVisible({ timeout: PAGE_LOAD })
    await expect(dialog.locator('[data-testid^="task-library-already-"]')).toHaveCount(8, { timeout: PAGE_LOAD })
    await expect(dialog.getByTestId('task-library-summary')).toContainText('0 tasks')
    await expect(dialog.getByTestId('task-library-add')).toBeDisabled()
    await page.keyboard.press('Escape')
  })

  test('⋯ → Save to library makes a blueprint of the task', async ({ page }) => {
    await login(page)
    const response = await page.request.post(`/api/tasks/projects/${projectId}`, {
      data: { title: `Calibrate the sensor ${RUN}`, status: 'todo' },
    })
    const task = (await response.json()).data as { key: string }
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list&group=none&task=${task.key}`, {
      waitUntil: 'domcontentloaded',
    })
    const panel = page.getByTestId('task-detail-panel')
    await expect(panel).toBeVisible({ timeout: PAGE_LOAD })
    await panel.getByTestId('task-detail-menu').click()
    await page.getByTestId('task-detail-save-library').click()
    await expect(page.getByText('Saved to the task library')).toBeVisible({ timeout: PAGE_LOAD })
    const library = await (await page.request.get('/api/tasks/library')).json()
    expect(library.data.blueprints.map((item: { title: string }) => item.title)).toContain(
      `Calibrate the sensor ${RUN}`
    )
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the views sheet opens the library; a picked task is added', async ({ page }) => {
    await login(page)
    await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
    // Hydrated (the floating New task turns on), so the title opens the views sheet.
    await expect(page.getByTestId('tasks-new-fab')).toBeEnabled({ timeout: PAGE_LOAD })
    await page.getByTestId('tasks-view-title').tap()
    await page.getByTestId('tasks-views-sheet-nav-library').tap()
    const dialog = page.getByTestId('task-library-dialog')
    await expect(dialog).toBeVisible({ timeout: PAGE_LOAD })
    await expect(dialog.getByTestId('task-library-kit-all')).toBeVisible({ timeout: PAGE_LOAD })
    await dialog.getByTestId('task-library-clear').tap()
    const library = await (await page.request.get('/api/tasks/library')).json()
    const blueprint = library.data.blueprints.find((item: { title: string }) => item.title.startsWith('Calibrate'))
    await dialog.getByTestId('task-library-kit-all').tap()
    await dialog.getByTestId(`task-library-pick-${blueprint.id}`).tap()
    await expect(dialog.getByTestId('task-library-summary')).toContainText('1 task')
    await dialog.getByTestId('task-library-add').tap()
    await expect(dialog).toBeHidden({ timeout: PAGE_LOAD })
    await expect(page.getByText(`Calibrate the sensor ${RUN}`).first()).toBeVisible({ timeout: PAGE_LOAD })
  })
})
