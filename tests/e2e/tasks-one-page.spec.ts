import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import {
  chooseTaskChip,
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
} from './helpers/tasks-user'

/**
 * The one Tasks page (Stage 11B): old URLs land on views, No project, search, the project ⋯ menu, the desktop hover
 * Assign and the phone views sheet.
 */
const RUN = Date.now()
const SLUG = `e2e-onepage-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'onepage')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E One Page ${RUN}`, slug: SLUG },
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

const params = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams.entries())

test('old Tasks URLs open the matching view', async ({ page }) => {
  test.slow()
  await login(page)
  const epic = await page.request.post(`/api/tasks/projects/${projectId}/epics`, { data: { title: `Epic ${RUN}` } })
  expect(epic.status(), await epic.text()).toBe(201)
  const epicId = (await epic.json()).data.id as string

  await page.goto('/tasks/mine?assignee=anyone&layout=board', { waitUntil: 'domcontentloaded' })
  await expect.poll(() => params(page)).toEqual({ view: 'my', assignee: '', layout: 'board' })
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-view-title')).toContainText('My tasks')

  await page.goto('/tasks/personal?new=1', { waitUntil: 'domcontentloaded' })
  await expect.poll(() => params(page)).toMatchObject({ view: 'all', project: 'personal' })
  await expect(page.getByTestId('task-create-dialog')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-create-project')).toHaveValue('personal')
  await page.keyboard.press('Escape')

  // A link to the old project board (here: filtered by an epic) shows that project's tasks on All tasks.
  await page.goto(`/tasks?epic=${epicId}`, { waitUntil: 'domcontentloaded' })
  await expect
    .poll(() => params(page))
    .toEqual({ view: 'all', project: projectId, status: '', epic: epicId, group: 'none', layout: 'board' })
  await expect(page.getByTestId('tasks-view-title')).toContainText('All tasks')
  await expect(page.getByTestId('task-chip-epic')).toContainText(`Epic ${RUN}`, { timeout: PAGE_LOAD })

  // Plain /tasks is My tasks.
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-view-title')).toContainText('My tasks', { timeout: PAGE_LOAD })
  await expect.poll(() => params(page)).toEqual({})
})

test('No project: a task created there gets its own key; settings have no GitHub tab', async ({ page }) => {
  await login(page)
  await page.goto('/tasks?view=all', { waitUntil: 'domcontentloaded' })
  // Interactive first: a click on the server-rendered shortcut before hydration does nothing.
  await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
  await page.getByTestId('task-project-shortcut-none').click({ timeout: PAGE_LOAD })
  await expect.poll(() => params(page)).toEqual({ view: 'all', project: 'none' })
  await expect(page.getByTestId('tasks-empty')).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId('tasks-new').click()
  await expect(page.getByTestId('task-create-project')).toHaveValue('none')
  await page.getByTestId('task-create-title').fill(`Office chairs ${RUN}`)
  const created = page.waitForResponse(
    (r) => /\/api\/tasks\/projects\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const task = (await (await created).json()).data as { key: string; projectId: string }
  expect(task.key).toMatch(/^TEAM\d*-1$/)
  await expect(page.getByTestId(`task-row-${task.key}`)).toBeVisible({ timeout: PAGE_LOAD })

  // It is nowhere among the workspace's projects.
  const projects = await page.request.get('/api/projects', { maxRetries: 1 })
  expect(JSON.stringify(await projects.json())).not.toContain(task.projectId)

  await page.getByTestId('tasks-project-menu').click()
  await page.getByTestId('tasks-project-settings').click()
  await expect(page.getByTestId('tasks-settings-key')).toHaveValue(task.key.split('-')[0]!, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-settings-tab-labels')).toBeVisible()
  await expect(page.getByTestId('tasks-settings-tab-github')).toHaveCount(0)
})

test('search finds tasks by title and by part of the key', async ({ page }) => {
  await login(page)
  const a = await createTask(page.request, projectId, { title: `Searchable alpha ${RUN}` })
  const b = await createTask(page.request, projectId, { title: `Other beta ${RUN}` })
  await page.goto('/tasks?view=all', { waitUntil: 'domcontentloaded' })
  // The list is in: the page is interactive.
  await expect(page.getByTestId(`task-row-${a.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-search-toggle').click()
  await page.getByTestId('tasks-search').fill('alpha')
  await expect(page).toHaveURL(/q=alpha/)
  await expect(page.getByTestId(`task-row-${a.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${b.key}`)).toHaveCount(0)
  await page.getByTestId('tasks-search').fill(b.key.toLowerCase())
  await expect(page.getByTestId(`task-row-${b.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${a.key}`)).toHaveCount(0)
})

test('desktop rows show Assign on hover, which opens the sheet on the people only', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectId, { title: `Hover ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  await row.hover()
  await page.getByTestId(`task-assign-${task.key}`).click()
  const sheet = page.getByTestId('task-actions-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.locator(`[data-testid="task-actions-assignee-${owner.userId}"]`)).toBeVisible({
    timeout: PAGE_LOAD,
  })
  await expect(sheet.getByTestId('task-actions-status-done')).toHaveCount(0)
  await expect(sheet.getByTestId('task-actions-move-personal')).toHaveCount(0)
})

test('Move to personal from the sheet opens the Move dialog on the page with Personal chosen', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectId, { title: `Sheet move ${RUN}` })
  await page.goto(`/tasks?view=all&project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  await row.hover()
  await page.getByTestId(`task-actions-${task.key}`).click()
  await page.getByTestId('task-actions-move-personal').click()
  // Moves happen on the Tasks page itself now (#180), with the same warning before anything changes.
  await expect(page.getByTestId('task-move-dialog-destination')).toHaveValue('personal', { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-move-dialog-personal-warning')).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/tasks')
})

test('a task page link with move=none moves the task to No project after the preview', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, projectId, { title: `To No project ${RUN}` })
  const ws = await page.request.post('/api/tasks/workspace-project')
  expect(ws.ok(), await ws.text()).toBeTruthy()
  const workspaceProjectId = (await ws.json()).data.id as string
  await page.goto(`/tasks/${task.key}?project=${projectId}&move=none`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-move-destination')).toHaveValue(workspaceProjectId, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-move-keeps-all').or(page.getByTestId('task-move-drops'))).toBeVisible({
    timeout: PAGE_LOAD,
  })
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(/\/tasks\/TEAM\d*-\d+/, { timeout: PAGE_LOAD })
})

test('a personal task link with move=none opens its Move dialog on No project', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, 'personal', { title: `Personal to team ${RUN}` })
  await page.goto(`/tasks/${task.key}?move=none`, { waitUntil: 'domcontentloaded' })
  const select = page.getByTestId('task-move-project-select')
  await expect(select).toBeVisible({ timeout: PAGE_LOAD })
  await expect(select.locator('option:checked')).toHaveText(/No project/)
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(/\/tasks\/TEAM\d*-\d+/, { timeout: PAGE_LOAD })
})

test('New task on an epic filter starts in that epic, so it stays in view', async ({ page }) => {
  await login(page)
  const epic = await page.request.post(`/api/tasks/projects/${projectId}/epics`, { data: { title: `Focus ${RUN}` } })
  expect(epic.status(), await epic.text()).toBe(201)
  const epicId = (await epic.json()).data.id as string
  await page.goto(`/tasks?view=all&project=${projectId}&epic=${epicId}&layout=list`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-chip-epic')).toContainText(`Focus ${RUN}`, { timeout: PAGE_LOAD })
  await page.getByTestId('tasks-new').click()
  await page.getByTestId('task-create-title').fill(`In focus ${RUN}`)
  const created = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await expect(page.getByTestId('task-create-submit')).toBeEnabled({ timeout: PAGE_LOAD })
  await page.getByTestId('task-create-submit').click()
  const task = (await (await created).json()).data as { key: string; epicId: string | null }
  expect(task.epicId).toBe(epicId)
  await expect(page.getByTestId(`task-row-${task.key}`)).toBeVisible({ timeout: PAGE_LOAD })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the view name opens the views sheet; a project shortcut filters', async ({ page }) => {
    await login(page)
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    // Interactive first: a tap on the server-rendered view name before hydration does nothing.
    await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
    await page.getByTestId('tasks-view-title').click({ timeout: PAGE_LOAD })
    const sheet = page.getByTestId('tasks-views-sheet')
    await expect(sheet).toBeVisible()
    await sheet.getByTestId(`task-project-shortcut-${projectId}`).click()
    await expect(sheet).toBeHidden()
    await expect.poll(() => params(page)).toEqual({ view: 'all', project: projectId })
    await expect(page.getByTestId('tasks-view-title')).toContainText(`E2E One Page ${RUN}`)
    // The chips stay one sideways row.
    const sizes = await page.getByTestId('tasks-filters').evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
      height: element.clientHeight,
    }))
    expect(sizes.scroll).toBeGreaterThan(sizes.client)
    expect(sizes.height).toBeLessThanOrEqual(44)
    await chooseTaskChip(page, 'status', 'Done')
    await expect(page.getByTestId('task-chip-status-changed')).toBeVisible()
  })
})
