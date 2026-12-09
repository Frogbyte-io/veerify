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
} from './helpers/tasks-user'

/**
 * Tasks labels (Stage 08A): managed in Tasks settings → Labels, added from the task page and quick-create, shown on
 * cards, filtered and saved in views, grouped in the list, dropped when a task moves to personal tasks. One project
 * in this file's own workspace; the tests share it and run serially.
 */
const RUN = Date.now()
const SLUG = `e2e-labels-${RUN}`

let projectId = ''
let alphaKey = ''
let betaKey = ''
let plainKey = ''
let member: WorkspaceMemberFixture | null = null

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'labels')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId, member?.userId ?? ''],
  })
})

async function login(page: Page, credentials: LoginCredentials = owner) {
  // Sign-in is rate limited per IP (a few per 10 s) and these tests are short: wait out a 429 instead of failing.
  for (let attempt = 1; ; attempt++) {
    try {
      await loginViaProgrammaticPage(page, credentials)
      break
    } catch (err) {
      if (attempt >= 4 || !String(err).includes('(429)')) throw err
      await new Promise((resolve) => setTimeout(resolve, 11_000))
    }
  }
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

async function labelsByName(request: APIRequestContext): Promise<Record<string, { id: string; color: string }>> {
  const response = await request.get(`/api/tasks/projects/${projectId}/labels`, { maxRetries: 1 })
  expect(response.ok(), await response.text()).toBeTruthy()
  const list = (await response.json()).data as { id: string; name: string; color: string }[]
  return Object.fromEntries(list.map((label) => [label.name, label]))
}

/** Opens the label form (new or edit), fills it and saves. */
async function fillLabelForm(page: Page, name: string, color: string) {
  const form = page.getByTestId('task-labels-form')
  await expect(form).toBeVisible()
  await page.getByTestId('task-labels-name').fill(name)
  await page.getByTestId(`task-labels-color-${color}`).click()
  await page.getByTestId('task-labels-save').click()
  await expect(form).toBeHidden({ timeout: PAGE_LOAD })
}

function card(page: Page, key: string) {
  return page.getByTestId(`task-card-${key}`)
}

test('a project admin creates, renames and recolours labels in Tasks settings', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, owner)
  const created = await page.request.post('/api/projects', { data: { name: `E2E Labels ${RUN}`, slug: SLUG } })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  await login(page)
  alphaKey = (await createTask(page.request, { title: `Alpha ${RUN}` })).key
  betaKey = (await createTask(page.request, { title: `Beta ${RUN}` })).key
  plainKey = (await createTask(page.request, { title: `Plain ${RUN}` })).key

  await page.goto('/tasks/settings?tab=labels', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-labels-empty')).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId('task-labels-new').click()
  await fillLabelForm(page, 'Frontend', 'Blue')
  await page.getByTestId('task-labels-new').click()
  await fillLabelForm(page, 'Backend', 'Green')
  await expect(page.getByTestId('task-labels-row-Frontend')).toBeVisible()
  await expect(page.getByTestId('task-labels-row-Backend')).toBeVisible()

  // A second label with the same name (ignoring case) is refused in the form.
  await page.getByTestId('task-labels-new').click()
  await page.getByTestId('task-labels-name').fill('frontend')
  await page.getByTestId('task-labels-save').click()
  await expect(page.getByTestId('task-labels-form-error')).toContainText('already exists')
  await page.keyboard.press('Escape')

  // Rename and recolour.
  await page.getByTestId('task-labels-edit-Backend').click()
  await fillLabelForm(page, 'Server', 'Red')
  await expect(page.getByTestId('task-labels-row-Server')).toBeVisible()
  await expect(page.getByTestId('task-labels-row-Backend')).toHaveCount(0)
  const labels = await labelsByName(page.request)
  expect(labels.Server?.color).toBe('#ef4444')
  expect(labels.Frontend?.color).toBe('#3b82f6')

  // The GitHub tab is still there.
  await page.getByTestId('tasks-settings-tab-github').click()
  await expect(page).toHaveURL(/tab=github/)
})

test('a member adds labels on the task page, creates one from the picker and sees settings read-only', async ({
  browser,
}) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    member = await createWorkspaceMember(page.request, { organizationId: owner.organizationId })
    await login(page, member)

    await page.goto(`/tasks/${alphaKey}`, { waitUntil: 'domcontentloaded' })
    const picker = page.getByTestId('task-label-picker')
    await expect(picker).toBeEnabled({ timeout: PAGE_LOAD })
    await picker.click()
    await page.getByTestId('task-label-picker-option-Frontend').click()
    const chips = page.getByTestId('task-labels')
    await expect(chips.getByTestId('task-label-chip-Frontend')).toBeVisible({ timeout: PAGE_LOAD })

    // A new label from the picker: typed, then "Create label".
    await page.getByTestId('task-label-picker-search').fill('Needs design')
    await page.getByTestId('task-label-picker-create').click()
    await expect(chips.getByTestId('task-label-chip-Needs design')).toBeVisible({ timeout: PAGE_LOAD })
    await page.keyboard.press('Escape')

    // Remove one from its chip.
    await chips.getByTestId('task-label-remove-Needs design').click()
    await expect(chips.getByTestId('task-label-chip-Needs design')).toHaveCount(0, { timeout: PAGE_LOAD })
    await expect(page.getByTestId('task-activity')).toContainText('removed the label "Needs design"', {
      timeout: PAGE_LOAD,
    })

    // Settings: the list, no edit or delete, and a note why.
    await page.goto('/tasks/settings?tab=labels', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-labels-row-Needs design')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('task-labels-readonly')).toBeVisible()
    await expect(page.getByTestId('task-labels-new')).toHaveCount(0)
    await expect(page.getByTestId('task-labels-edit-Frontend')).toHaveCount(0)
    await expect(page.getByTestId('task-labels-delete-Frontend')).toHaveCount(0)
    const labels = await labelsByName(page.request)
    expect(
      (
        await page.request.patch(`/api/tasks/projects/${projectId}/labels/${labels.Frontend!.id}`, {
          data: { name: 'Taken' },
        })
      ).status()
    ).toBe(403)
  } finally {
    await context.close()
  }
})

test('quick-create with a label; cards show the chips', async ({ page }) => {
  await login(page)
  const labels = await labelsByName(page.request)
  const patched = await page.request.patch(`/api/tasks/projects/${projectId}/${betaKey}`, {
    data: { labelIds: [labels.Frontend!.id, labels.Server!.id] },
  })
  expect(patched.ok(), await patched.text()).toBeTruthy()

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(card(page, betaKey)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(card(page, betaKey).getByTestId('task-label-chip-Frontend')).toBeVisible()
  await expect(card(page, betaKey).getByTestId('task-label-chip-Server')).toBeVisible()
  await expect(card(page, alphaKey).getByTestId('task-label-chip-Frontend')).toBeVisible()
  await expect(card(page, plainKey).getByTestId('task-card-labels')).toHaveCount(0)

  await page.getByTestId('tasks-new').click()
  await page.getByTestId('task-create-title').fill(`Quick ${RUN}`)
  await page.getByTestId('task-create-label-picker').click()
  await page.getByTestId('task-create-label-picker-option-Server').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('task-create-labels').getByTestId('task-label-chip-Server')).toBeVisible()
  await page.getByTestId('task-create-submit').click()
  await expect(page.getByTestId('task-create-dialog')).toBeHidden({ timeout: PAGE_LOAD })
  // The card itself (it carries the task id), not its link or chip row.
  const quick = page.locator('[data-task-id]', { hasText: `Quick ${RUN}` })
  await expect(quick.getByTestId('task-label-chip-Server')).toBeVisible({ timeout: PAGE_LOAD })
})

test('filters by label, saves the view, and filters by No label', async ({ page }) => {
  await login(page)
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(card(page, plainKey)).toBeVisible({ timeout: PAGE_LOAD })

  await page.getByTestId('tasks-filter-labels').click()
  await page.getByTestId('tasks-filter-labels-option-Frontend').click()
  await page.keyboard.press('Escape')
  await expect(card(page, plainKey)).toHaveCount(0, { timeout: PAGE_LOAD })
  await expect(card(page, alphaKey)).toBeVisible()
  await expect(card(page, betaKey)).toBeVisible()
  await expect(page.getByTestId('tasks-filter-labels')).toContainText('Frontend')

  await page.getByTestId('task-view-add').click()
  await page.getByTestId('task-view-name').fill(`Frontend ${RUN}`)
  await page.getByTestId('task-view-visibility-private').check()
  await page.getByTestId('task-view-submit').click()
  await expect(page.getByTestId('task-view-dialog')).toBeHidden()
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBeTruthy()
  const viewId = new URL(page.url()).searchParams.get('view')!

  await page.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
  await expect(card(page, alphaKey)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(card(page, plainKey)).toHaveCount(0)
  await expect(page.getByTestId('tasks-filter-labels')).toContainText('Frontend')

  // No label: only the task without labels (on the default tab).
  await page.getByTestId('task-view-tab-default').click()
  await expect(card(page, plainKey)).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-filter-labels').click()
  await page.getByTestId('tasks-filter-labels-none').click()
  await page.keyboard.press('Escape')
  await expect(card(page, alphaKey)).toHaveCount(0, { timeout: PAGE_LOAD })
  await expect(card(page, plainKey)).toBeVisible()
  expect(new URL(page.url()).searchParams.get('labels')).toBe('none')
})

test('group by label lists a task with two labels under each', async ({ page }) => {
  await login(page)
  await page.goto('/tasks?layout=list&group=label', { waitUntil: 'domcontentloaded' })
  const grouped = page.getByTestId('tasks-list-grouped')
  await expect(grouped).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-group')).toHaveValue('label')
  const labels = await labelsByName(page.request)
  const frontend = page.getByTestId(`task-group-${labels.Frontend!.id}`)
  const server = page.getByTestId(`task-group-${labels.Server!.id}`)
  await expect(frontend.getByTestId(`task-row-${betaKey}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(server.getByTestId(`task-row-${betaKey}`)).toBeVisible()
  await expect(page.getByTestId('task-group-none').getByTestId(`task-row-${plainKey}`)).toBeVisible()
  await expect(page.locator(`[data-testid="task-row-${betaKey}"]`)).toHaveCount(2)
  // Each copy of the row shows both of its labels.
  for (const group of [frontend, server]) {
    const row = group.getByTestId(`task-row-${betaKey}`)
    await expect(row.getByTestId('task-label-chip-Frontend')).toBeVisible()
    await expect(row.getByTestId('task-label-chip-Server')).toBeVisible()
  }
})

test('deleting a label takes it off the cards', async ({ page }) => {
  await login(page)
  await page.goto('/tasks/settings?tab=labels', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-labels-row-Server')).toContainText('2 tasks', { timeout: PAGE_LOAD })
  await page.getByTestId('task-labels-delete-Server').click()
  await page.getByTestId('task-labels-delete-confirm').click()
  await expect(page.getByTestId('task-labels-row-Server')).toHaveCount(0, { timeout: PAGE_LOAD })

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(card(page, betaKey).getByTestId('task-label-chip-Frontend')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(card(page, betaKey).getByTestId('task-label-chip-Server')).toHaveCount(0)
})

test('moving a task to personal tasks drops its labels', async ({ page }) => {
  await login(page)
  const response = await page.request.post(`/api/tasks/projects/${projectId}/${betaKey}/transfer`, {
    data: { to: 'personal' },
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  const moved = (await response.json()).data as { key: string; labels: unknown[] }
  expect(moved.labels).toEqual([])
  await page.goto(`/tasks/${moved.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-activity')).toContainText('dropping the label "Frontend"', {
    timeout: PAGE_LOAD,
  })
  // Personal tasks have no labels row.
  await expect(page.getByTestId('task-labels')).toHaveCount(0)
})
