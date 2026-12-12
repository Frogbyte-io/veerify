import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage, type LoginCredentials } from './helpers/auth'
import { createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'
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
 * Views of the one Tasks page (Stage 11): saved views of one kind (private or shared), the built-in My tasks and
 * All tasks (adjusted per person; workspace owners/admins set the workspace default), Reset, and `?view=` links.
 */
const RUN = Date.now()
const SLUG_A = `e2e-views-a-${RUN}`

let projectA = ''
let privateViewId = ''
let sharedViewId = ''
let highKey = ''
let bugKey = ''
let otherMember: WorkspaceMemberFixture | null = null
// Workspace W2 (made by the cross-workspace link test): its project, a task there and a saved view.
const w2 = { orgId: '', projectId: '', taskKey: '', viewId: '' }

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'views')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId, otherMember?.userId ?? ''],
  })
})

async function login(page: Page, credentials: LoginCredentials = owner) {
  await loginViaProgrammaticPage(page, credentials)
}

async function createTask(request: APIRequestContext, projectId: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

/** Saves the page's current setup as a new view ("Save as view") and returns its id (from the URL). */
async function saveView(page: Page, name: string, shared = false) {
  await page.getByTestId('tasks-save-view').click()
  const dialog = page.getByTestId('task-view-dialog')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-view-new-name').fill(name)
  if (shared) await page.getByTestId('task-view-new-shared').click()
  await page.getByTestId('task-view-new-save').click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toMatch(/^[0-9a-f-]{36}$/)
  return new URL(page.url()).searchParams.get('view') as string
}

/** A task as a list row or a board card (All tasks is a board by now: the workspace default test set it). */
const shown = (page: Page, key: string) =>
  page.locator(`[data-testid="task-row-${key}"], [data-testid="task-card-${key}"]`)

const params = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams.entries())

test('saves a private view and a shared one; the URL then names only the view', async ({ page }) => {
  test.slow()
  await login(page)
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E Views A ${RUN}`, slug: SLUG_A },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectA = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${SLUG_A}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  highKey = (await createTask(page.request, projectA, { title: `High ${RUN}`, priority: 'high' })).key
  bugKey = (await createTask(page.request, projectA, { title: `Bug ${RUN}`, type: 'bug' })).key

  await page.goto(`/tasks?view=all&project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-new')).toBeEnabled({ timeout: PAGE_LOAD })
  await chooseTaskChip(page, 'priority', 'High')
  await expect(page.getByTestId('task-chip-priority-changed')).toBeVisible()
  await expect(page.getByTestId(`task-row-${highKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${bugKey}`)).toHaveCount(0)
  privateViewId = await saveView(page, `High ${RUN}`)
  expect(params(page)).toEqual({ view: privateViewId })
  await expect(page.getByTestId('tasks-changed')).toHaveCount(0)
  await expect(page.getByTestId(`task-view-${privateViewId}`)).toContainText(`High ${RUN}`)
  await expect(page.getByTestId(`task-view-count-${privateViewId}`)).toHaveText('1')

  await chooseTaskChip(page, 'priority', 'Any priority')
  await chooseTaskChip(page, 'type', 'Bug')
  sharedViewId = await saveView(page, `Bugs ${RUN}`, true)
  await expect(page.getByTestId(`task-row-${bugKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${highKey}`)).toHaveCount(0)
  const stored = await page.request.get(`/api/tasks/views/${sharedViewId}`, { maxRetries: 1 })
  expect((await stored.json()).data).toMatchObject({
    visibility: 'workspace',
    projectId: projectA,
    config: { filters: { project: projectA, type: 'bug', priority: '' } },
  })
})

test('Reset brings back the view after a local change', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=${privateViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${highKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await chooseTaskChip(page, 'priority', 'Low')
  await expect(page).toHaveURL(/priority=low/)
  await expect(page.getByTestId(`task-row-${highKey}`)).toHaveCount(0)
  await page.getByTestId('tasks-reset-view').click()
  await expect.poll(() => params(page)).toEqual({ view: privateViewId })
  await expect(page.getByTestId(`task-row-${highKey}`)).toBeVisible({ timeout: PAGE_LOAD })
})

test('a member sees only the shared view, cannot change it, and saves it as their own', async ({ page, browser }) => {
  await login(page)
  otherMember = await createWorkspaceMember(page.request, { organizationId: owner.organizationId })
  const context = await browser.newContext()
  const memberPage = await context.newPage()
  try {
    await login(memberPage, otherMember)
    await memberPage.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId(`task-view-${sharedViewId}`)).toBeVisible({ timeout: PAGE_LOAD })
    await expect(memberPage.getByTestId(`task-view-${privateViewId}`)).toHaveCount(0)
    const hidden = await memberPage.request.get(`/api/tasks/views/${privateViewId}`, { maxRetries: 1 })
    expect(hidden.status()).toBe(404)

    await memberPage.getByTestId(`task-view-${sharedViewId}`).click()
    await expect(memberPage.getByTestId(`task-row-${bugKey}`)).toBeVisible({ timeout: PAGE_LOAD })
    await chooseTaskChip(memberPage, 'priority', 'Low')
    await memberPage.getByTestId('tasks-save-view').click()
    // Not theirs: no Save changes, only Save as a new view.
    await expect(memberPage.getByTestId('task-view-save-changes')).toHaveCount(0)
    await memberPage.getByTestId('task-view-new-name').fill(`Mine ${RUN}`)
    await memberPage.getByTestId('task-view-new-save').click()
    await expect.poll(() => new URL(memberPage.url()).searchParams.get('view')).not.toBe(sharedViewId)
    const refused = await memberPage.request.patch(`/api/tasks/views/${sharedViewId}`, { data: { name: 'Taken' } })
    expect(refused.status()).toBe(403)
  } finally {
    await context.close()
  }
})

test('the creator saves changes, renames, re-shares and deletes a view', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=${sharedViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${bugKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-layout-board').click()
  // A layout is not a filter: no "Filters changed" row, but the view's dialog still saves it.
  await expect(page.getByTestId('tasks-changed')).toHaveCount(0)
  await page.getByTestId('tasks-nav-new-view').click()
  await page.getByTestId('task-view-save-changes').click()
  await expect(page.getByTestId('task-view-dialog')).toBeHidden()
  await expect.poll(() => params(page)).toEqual({ view: sharedViewId })
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId('tasks-nav-new-view').click()
  await page.getByTestId('task-view-rename').fill(`Bug board ${RUN}`)
  await page.getByTestId('task-view-rename-shared').click()
  await page.getByTestId('task-view-rename-save').click()
  await expect(page.getByTestId(`task-view-${sharedViewId}`)).toContainText(`Bug board ${RUN}`)
  const stored = await page.request.get(`/api/tasks/views/${sharedViewId}`, { maxRetries: 1 })
  expect((await stored.json()).data).toMatchObject({ visibility: 'private', config: { layout: 'board' } })

  await page.getByTestId('tasks-nav-new-view').click()
  await page.getByTestId('task-view-delete').click()
  await expect(page.getByTestId(`task-view-${sharedViewId}`)).toHaveCount(0)
  await expect.poll(() => params(page)).toEqual({})
})

test('built-in views: a member adjusts My tasks for themselves; an admin sets the workspace default', async ({
  page,
  browser,
}) => {
  await login(page)
  // The admin (workspace owner) saves All tasks as a board for everyone.
  await page.goto('/tasks?view=all', { waitUntil: 'domcontentloaded' })
  // Interactive first: a click on the server-rendered layout switch before hydration does nothing.
  await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
  await page.getByTestId('tasks-layout-board').click({ timeout: PAGE_LOAD })
  // A layout alone is not "Filters changed"; the views column's dialog saves it.
  await page.getByTestId('tasks-nav-new-view').click()
  await page.getByTestId('task-view-save-default').click()
  await expect(page.getByTestId('task-view-dialog')).toBeHidden()

  const context = await browser.newContext()
  const memberPage = await context.newPage()
  try {
    await login(memberPage, otherMember!)
    await memberPage.goto('/tasks?view=all', { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })

    // A member cannot set the default, only their own.
    await memberPage.getByTestId('task-view-focus').click()
    await memberPage.getByTestId('tasks-layout-board').click()
    await memberPage.getByTestId('tasks-nav-new-view').click()
    await expect(memberPage.getByTestId('task-view-save-default')).toHaveCount(0)
    await memberPage.getByTestId('task-view-save-mine').click()
    await memberPage.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
    // The owner's My tasks is still a list.
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-layout-list')).toHaveAttribute('aria-pressed', 'true', {
      timeout: PAGE_LOAD,
    })

    await memberPage.getByTestId('tasks-nav-new-view').click()
    await memberPage.getByTestId('task-view-reset-mine').click()
    await memberPage.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('tasks-layout-list')).toHaveAttribute('aria-pressed', 'true', {
      timeout: PAGE_LOAD,
    })
  } finally {
    await context.close()
  }
})

test('a link to a saved view of another of my workspaces switches there and opens it', async ({ page }) => {
  test.slow()
  await login(page)
  const org = await page.request.post('/api/orgs', {
    data: { name: `E2E Views W2 ${RUN}`, slug: `e2e-views-w2-${RUN}` },
  })
  expect(org.status(), await org.text()).toBe(201)
  const orgId = (await org.json()).data.id as string
  try {
    const toW2 = await page.request.post('/api/organizations/active', { data: { organizationId: orgId } })
    expect(toW2.ok(), await toW2.text()).toBeTruthy()
    const madeW2 = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E W2 ${RUN}`, slug: `e2e-views-w2p-${RUN}` },
    })
    expect(madeW2.status(), await madeW2.text()).toBe(201)
    const w2Id = (await madeW2.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/e2e-views-w2p-${RUN}`, {
      data: { settings: { tasksEnabled: true } },
    })
    expect(on.ok(), await on.text()).toBeTruthy()
    const inW2 = await createTask(page.request, w2Id, { title: `In W2 ${RUN}`, priority: 'urgent' })
    const created = await page.request.post('/api/tasks/views', {
      data: { name: `W2 urgent ${RUN}`, config: { filters: { priority: 'urgent' } } },
    })
    expect(created.status(), await created.text()).toBe(201)
    const viewId = (await created.json()).data.id as string
    Object.assign(w2, { orgId, projectId: w2Id, taskKey: inW2.key, viewId })

    // Back in the first workspace, the link moves to W2 with the view open instead of dropping it.
    const back = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(back.ok(), await back.text()).toBeTruthy()
    await page.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-view-title')).toContainText(`W2 urgent ${RUN}`, { timeout: PAGE_LOAD })
    await expect(page.getByTestId(`task-view-${viewId}`)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId(`task-row-${inW2.key}`)).toBeVisible({ timeout: PAGE_LOAD })
    expect(params(page)).toEqual({ view: viewId })
    const active = (await (await page.request.get('/api/projects/active', { maxRetries: 1 })).json()).data
    expect(active.organization.id).toBe(orgId)
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('the same link followed inside the app switches too; a switch back drops the old project filter', async ({
  page,
}) => {
  test.slow()
  await login(page)
  try {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    await page.goto(`/tasks?view=all&project=${projectA}`, { waitUntil: 'domcontentloaded' })
    await expect(shown(page, highKey)).toBeVisible({ timeout: PAGE_LOAD })
    // The router below is the hydrated app's: wait for it.
    await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
    // A client-side navigation (the page instance is reused) to W2's view.
    await page.evaluate(async (viewId) => {
      const host = document.querySelector('#__nuxt') as unknown as {
        __vue_app__: { config: { globalProperties: { $router: { push: (to: string) => Promise<unknown> } } } }
      }
      await host.__vue_app__.config.globalProperties.$router.push(`/tasks?view=${viewId}`)
    }, w2.viewId)
    await expect(page.getByTestId('tasks-view-title')).toContainText(`W2 urgent ${RUN}`, { timeout: PAGE_LOAD })
    await expect(shown(page, w2.taskKey)).toBeVisible({ timeout: PAGE_LOAD })
    const active = (await (await page.request.get('/api/projects/active', { maxRetries: 1 })).json()).data
    expect(active.organization.id).toBe(w2.orgId)

    // W2's project in All tasks, then another tab switches back to the first workspace.
    await page.goto(`/tasks?view=all&project=${w2.projectId}`, { waitUntil: 'domcontentloaded' })
    await expect(shown(page, w2.taskKey)).toBeVisible({ timeout: PAGE_LOAD })
    await expect.poll(() => params(page)).toEqual({ view: 'all', project: w2.projectId })
    const back = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(back.ok(), await back.text()).toBeTruthy()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: {} })))
    await expect.poll(() => params(page)).toEqual({ view: 'all' })
    await expect(shown(page, highKey)).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('tasks-error')).toHaveCount(0)
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('New task in No project lands in the workspace shown, even after another tab switched', async ({ page }) => {
  await login(page)
  try {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    await page.goto('/tasks?view=all&project=none&layout=list', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-empty')).toBeVisible({ timeout: PAGE_LOAD })
    // Another tab makes W2 active; this page still shows the first workspace.
    const toW2 = await page.request.post('/api/organizations/active', { data: { organizationId: w2.orgId } })
    expect(toW2.ok(), await toW2.text()).toBeTruthy()
    await page.getByTestId('tasks-new').click()
    await expect(page.getByTestId('task-create-project')).toHaveValue('none')
    await page.getByTestId('task-create-title').fill(`Here ${RUN}`)
    const created = page.waitForResponse(
      (r) => /\/api\/tasks\/projects\/[0-9a-f-]{36}$/.test(r.url()) && r.request().method() === 'POST'
    )
    await page.getByTestId('task-create-submit').click()
    const task = (await (await created).json()).data as { projectId: string }
    const info = await page.request.get(`/api/tasks/projects/${task.projectId}/info`, { maxRetries: 1 })
    expect((await info.json()).data.organizationId).toBe(owner.organizationId)
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test("Cancel while a workspace's first No project is made leaves the personal task where it is", async ({ page }) => {
  await login(page)
  await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  const task = await createTask(page.request, 'personal', { title: `Stays mine ${RUN}` })
  // Making W2's No project takes a while, long enough to cancel.
  await page.route('**/api/tasks/workspace-project', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('task-move-to-project').click({ timeout: PAGE_LOAD })
  const select = page.getByTestId('task-move-project-select')
  await expect(select.locator(`option[value="none:${w2.orgId}"]`)).toHaveCount(1, { timeout: PAGE_LOAD })
  await select.selectOption(`none:${w2.orgId}`)
  const made = page.waitForResponse((r) => r.url().includes('/api/tasks/workspace-project'))
  await page.getByTestId('task-move-confirm').click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await made
  await page.waitForTimeout(500)
  const stored = await page.request.get(`/api/tasks/projects/personal/${task.id}`, { maxRetries: 1 })
  expect(stored.status()).toBe(200)
  expect(page.url()).toContain(`/tasks/${task.key}`)
})

test('a view saved after another tab switched workspace is saved in the workspace shown', async ({ page }) => {
  await login(page)
  try {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    await page.goto('/tasks?view=all&layout=list', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-view-title')).toContainText('All tasks', { timeout: PAGE_LOAD })
    // Interactive first: a click on the server-rendered chip before hydration does nothing.
    await expect(page.getByTestId('tasks-page')).toHaveAttribute('data-hydrated', 'true', { timeout: PAGE_LOAD })
    await chooseTaskChip(page, 'priority', 'High')
    const toW2 = await page.request.post('/api/organizations/active', { data: { organizationId: w2.orgId } })
    expect(toW2.ok(), await toW2.text()).toBeTruthy()
    const viewId = await saveView(page, `Stays home ${RUN}`, true)
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    const stored = await page.request.get(`/api/tasks/views/${viewId}`, { maxRetries: 1 })
    expect((await stored.json()).data.organizationId).toBe(owner.organizationId)
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('a link to a view this workspace does not have falls back to My tasks', async ({ page }) => {
  await login(page)
  await page.goto('/tasks?view=00000000-0000-4000-8000-000000000000', { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('This view is not available')).toBeVisible({ timeout: PAGE_LOAD })
  await expect.poll(() => params(page)).toEqual({})
  await expect(page.getByTestId('tasks-view-title')).toContainText('My tasks')
})
