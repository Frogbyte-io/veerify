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
 * Tasks collaboration (Stage 02B): epics, comments with Internal, mentions, feedback links with
 * "Create task" and "Mark linked feedback completed", links and the task mentions toggle.
 * The tests share one project and run serially.
 */
const RUN = Date.now()
const PROJECT_SLUG = `e2e-tasks-collab-${RUN}`

let projectId = ''
let otherProjectId = ''
const OTHER_SLUG = `e2e-tasks-collab-b-${RUN}`

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

// This file's own user and workspace: spec files run in parallel and must not share a user's active workspace.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'collab')
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createTask(page: Page, data: Record<string, unknown>) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function openTask(page: Page, key: string) {
  await page.goto(`/tasks/${key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-comments')).toBeVisible({ timeout: PAGE_LOAD })
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, owner)
    const created = await page.request.post('/api/projects', {
      data: { name: `E2E Tasks Collab ${RUN}`, slug: PROJECT_SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${PROJECT_SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  } finally {
    await page.close()
  }
})

test.afterAll(async () => {
  if (!owner) return
  // Hard deletes: this file's workspaces (projects, tasks, views, inbox rows) and users (personal tasks too).
  await cleanupTasksTestUsers({
    organizationIds: [...(await testUserOrganizationIds(owner.userId))],
    userIds: [owner.userId],
  })
})

test('create an epic, assign a task to it and filter the board by it', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles four pages (epics, task, board, epic) on first visit.
  test.slow()
  await login(page)
  const inside = await createTask(page, { title: 'Belongs to the epic' })
  const outside = await createTask(page, { title: 'No epic here' })

  await page.goto('/tasks/epics', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('epic-create-title')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('epic-create-title').fill('Launch')
  await page.getByTestId('epic-create').click()
  const row = page.locator('[data-testid^="epic-row-"]').filter({ hasText: 'Launch' })
  await expect(row).toBeVisible()
  await expect(row.getByTestId('epic-progress-text')).toHaveText('No tasks yet')
  const epicKey = ((await row.getAttribute('data-testid')) || '').replace('epic-row-', '')

  await openTask(page, inside.key)
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(inside.id))
  await page.getByTestId('task-epic').selectOption({ label: `${epicKey} Launch` })
  expect((await saved).ok()).toBeTruthy()
  await expect(page.getByTestId('task-activity-epic_changed')).toBeVisible()

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-card-${inside.key}`).getByTestId('task-card-epic')).toHaveText('Launch', {
    timeout: PAGE_LOAD,
  })
  await page.getByTestId('tasks-filter-epic').selectOption({ label: `${epicKey} Launch` })
  await expect(page).toHaveURL(/epic=/)
  await expect(page.getByTestId(`task-card-${inside.key}`)).toBeVisible()
  await expect(page.getByTestId(`task-card-${outside.key}`)).toHaveCount(0)

  await page.goto(`/tasks/epics/${epicKey}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`epic-task-${inside.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('epic-progress-text')).toHaveText('0 of 1 done')
})

test('comments can be internal or not', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Discuss me' })
  await openTask(page, task.key)

  await page.getByTestId('task-comment-input').fill('Visible to the team and later GitHub')
  await page.getByTestId('task-comment-submit').click()
  const shared = page.locator('[data-testid^="task-comment-"]').filter({ hasText: 'later GitHub' })
  await expect(shared).toBeVisible()
  await expect(shared.getByTestId('task-comment-internal-badge')).toHaveCount(0)
  // The author can edit and delete their own comment.
  await expect(shared.getByRole('button', { name: 'Edit' })).toBeVisible()

  await page.getByTestId('task-comment-internal').click()
  await page.getByTestId('task-comment-input').fill('Only for us')
  await page.getByTestId('task-comment-submit').click()
  const internal = page.locator('[data-testid^="task-comment-"]').filter({ hasText: 'Only for us' })
  await expect(internal.getByTestId('task-comment-internal-badge')).toBeVisible()

  const stored = await page.request.get(`/api/tasks/projects/${projectId}/${task.key}/comments`, { maxRetries: 1 })
  const comments = (await stored.json()).data as { body: string; internal: boolean }[]
  expect(comments.map((c) => [c.body, c.internal])).toEqual([
    ['Visible to the team and later GitHub', false],
    ['Only for us', true],
  ])
})

test('typing @ opens the picker and the mention renders as a chip after saving', async ({ page }) => {
  await login(page)
  const session = await (await page.request.get('/api/auth/session', { maxRetries: 1 })).json()
  const me = session.data.user as { id: string; name: string }
  const task = await createTask(page, { title: 'Mention someone' })
  await openTask(page, task.key)

  const input = page.getByTestId('task-comment-input')
  await input.click()
  await input.pressSequentially(`Please look @${me.name.slice(0, 2)}`)
  await expect(page.getByTestId('mention-picker')).toBeVisible()
  await page.getByTestId(`mention-option-${me.id}`).click()
  await expect(input).toHaveValue(`Please look @[${me.name}](user:${me.id}) `)
  await page.getByTestId('task-comment-submit').click()

  const comment = page.locator('[data-testid^="task-comment-"]').filter({ hasText: 'Please look' })
  await expect(comment.getByTestId('mention-chip')).toHaveText(`@${me.name}`)

  // Moving the caret away from the @query closes the picker, so Enter no longer replaces text.
  await input.pressSequentially(`hi @${me.name.slice(0, 2)}`)
  await expect(page.getByTestId('mention-picker')).toBeVisible()
  await page.keyboard.press('Home')
  await expect(page.getByTestId('mention-picker')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue(`
hi @${me.name.slice(0, 2)}`)
  await input.fill('')

  // The description has the same picker, and saved mentions show as chips under it.
  const description = page.getByTestId('task-description')
  await description.click()
  await description.pressSequentially(`For @${me.name.slice(0, 2)}`)
  await page.keyboard.press('Enter')
  await expect(description).toHaveValue(`For @[${me.name}](user:${me.id}) `)
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(task.id))
  await page.getByTestId('task-title').click()
  expect((await saved).ok()).toBeTruthy()
  await expect(page.getByTestId('task-description-preview').getByTestId('mention-chip')).toHaveText(`@${me.name}`)
})

test('Create task on a feedback post links it, and Done offers to complete the post', async ({ page }) => {
  await login(page)
  const created = await page.request.post('/api/feedback', {
    data: { projectId, title: `Dark mode please ${RUN}`, body: 'From e2e', feedbackType: 'feature_request' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const feedbackId = (await created.json()).data.id as string

  await page.goto(`/feedback/${feedbackId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('feedback-create-task')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('feedback-create-task').click()
  const linked = page.getByTestId('feedback-linked-tasks').locator('[data-testid^="feedback-linked-task-"]')
  await expect(linked).toHaveCount(1)
  await expect(linked).toContainText(`Dark mode please ${RUN}`)
  // The link names the task's project, so it opens there even from another workspace's post.
  await expect(linked).toHaveAttribute(
    'href',
    `/tasks/${await linked.getAttribute('data-testid').then((id) => (id || '').replace('feedback-linked-task-', ''))}?project=${projectId}`
  )
  await linked.click()
  await expect(page).toHaveURL(new RegExp(`project=${projectId}`))

  await expect(page.getByTestId(`task-feedback-${feedbackId}`)).toContainText(`Dark mode please ${RUN}`, {
    timeout: PAGE_LOAD,
  })
  await expect(page.getByTestId('task-complete-feedback-prompt')).toHaveCount(0)
  await page.getByTestId('task-status').selectOption('done')
  await page.getByTestId('task-complete-feedback').click()
  await expect(page.getByTestId(`task-feedback-status-${feedbackId}`)).toHaveText('Completed')
  await expect(page.getByTestId('task-complete-feedback-prompt')).toHaveCount(0)

  const post = await page.request.get(`/api/feedback/${feedbackId}`, { maxRetries: 1 })
  expect((await post.json()).data.status).toBe('completed')

  // Another post can be found and linked with the keyboard only.
  const second = await page.request.post('/api/feedback', {
    data: { projectId, title: `Keyboard link ${RUN}`, body: 'From e2e', feedbackType: 'feature_request' },
  })
  const secondId = (await second.json()).data.id as string
  await page.getByTestId('task-feedback-search').fill(`Keyboard link ${RUN}`)
  await expect(page.getByTestId(`task-feedback-result-${secondId}`)).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId(`task-feedback-result-${secondId}`)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`task-feedback-${secondId}`)).toBeVisible()
  await expect(page.getByTestId('task-feedback-search')).toBeFocused()
})

test('links can be added and removed', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Has links' })
  await openTask(page, task.key)

  await page.getByTestId('task-link-url').fill('https://github.com/acme/web/pull/7')
  await page.getByTestId('task-link-add').click()
  const link = page.getByTestId('task-links').getByRole('link', { name: 'https://github.com/acme/web/pull/7' })
  await expect(link).toBeVisible()
  await page.getByTestId('task-link-url').fill('https://github.com/acme/web/pull/8')
  await page.getByTestId('task-link-add').click()
  const other = page.getByTestId('task-links').getByRole('link', { name: 'https://github.com/acme/web/pull/8' })
  await expect(other).toBeVisible()

  // A removed link stays gone even when the reload after the removal fails.
  await page.route('**/links', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ status: 500, body: '{}' }) : route.continue()
  )
  const reload = page.waitForResponse((r) => r.url().endsWith('/links') && r.request().method() === 'GET')
  await page.getByRole('button', { name: 'Remove https://github.com/acme/web/pull/8' }).click()
  expect((await reload).status()).toBe(500)
  await expect(other).toHaveCount(0)
  await expect(link).toBeVisible()
  await page.unroute('**/links')

  await page.getByTestId('task-links').locator('[data-testid^="task-link-remove-"]').click()
  await expect(link).toHaveCount(0)
  await expect(page.getByTestId('task-links')).toContainText('No links.')
})

test('notification settings offer a task mentions toggle', async ({ page }) => {
  await login(page)
  await page.goto('/settings?tab=notifications', { waitUntil: 'domcontentloaded' })
  const toggle = page.getByTestId('pref-task-mentions')
  await expect(toggle).toBeVisible({ timeout: PAGE_LOAD })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  // The page also saves the browser timezone for reminders: wait for this toggle's own save.
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/api/notifications/preferences') &&
      r.request().method() === 'PUT' &&
      (r.request().postData() || '').includes('taskMentions')
  )
  await toggle.click()
  expect((await saved).ok()).toBeTruthy()
  const prefs = await (await page.request.get('/api/notifications/preferences', { maxRetries: 1 })).json()
  expect(prefs.data.taskMentions).toBe(false)
  // Leave the shared test user as it was.
  await page.request.put('/api/notifications/preferences', { data: { taskMentions: true } })
})

/** Client-side navigation, so the task page instance is kept when only the query changes. */
async function routerPush(page: Page, url: string) {
  await page.evaluate((to) => {
    const app = (document.querySelector('#__nuxt') as unknown as { __vue_app__: any }).__vue_app__
    return app.config.globalProperties.$router.push(to)
  }, url)
}

test('changing only ?project= on a task page loads that project task and saves there', async ({ page }) => {
  await login(page)
  const created = await page.request.post('/api/projects', {
    data: { name: `E2E Tasks Collab B ${RUN}`, slug: OTHER_SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  otherProjectId = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${OTHER_SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const inA = await createTask(page, { title: 'Task in A' })
  const madeInB = await page.request.post(`/api/tasks/projects/${otherProjectId}`, { data: { title: 'Task in B' } })
  const inB = (await madeInB.json()).data as { id: string }

  // A task id is a valid ref too, so these URLs share one path and differ only in the project.
  await page.goto(`/tasks/${inA.id}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue('Task in A', { timeout: PAGE_LOAD })
  await routerPush(page, `/tasks/${inA.id}?project=${otherProjectId}`)
  await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveCount(0)

  await page.goto(`/tasks/${inB.id}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
  await routerPush(page, `/tasks/${inB.id}?project=${otherProjectId}`)
  await expect(page.getByTestId('task-title')).toHaveValue('Task in B', { timeout: PAGE_LOAD })

  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH')
  await page.getByTestId('task-title').fill('Task in B, renamed')
  await page.getByTestId('task-title').press('Enter')
  const response = await saved
  expect(response.url()).toContain(`/api/tasks/projects/${otherProjectId}/${inB.id}`)
  const stored = await page.request.get(`/api/tasks/projects/${otherProjectId}/${inB.id}`, { maxRetries: 1 })
  expect((await stored.json()).data.title).toBe('Task in B, renamed')

  // A delete dialog left open does not survive the switch, so it cannot delete the next task.
  await page.getByTestId('task-delete').click()
  await expect(page.getByTestId('task-delete-confirm')).toBeVisible()
  await routerPush(page, `/tasks/${inB.id}?project=${projectId}`)
  await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-delete-confirm')).toHaveCount(0)
  expect(
    (await page.request.get(`/api/tasks/projects/${otherProjectId}/${inB.id}`, { maxRetries: 1 })).ok()
  ).toBeTruthy()
})

test('a title edit queued behind a pending save is still saved after leaving the page', async ({ page }) => {
  await login(page)
  const task = await createTask(page, { title: 'Queued edits' })
  await openTask(page, task.key)

  // Hold the first save so the second edit waits in the queue.
  const held: { continue: () => Promise<void> }[] = []
  await page.route(`**/api/tasks/projects/${projectId}/${task.id}`, (route) => {
    if (route.request().method() === 'PATCH' && held.length === 0) held.push(route)
    else route.continue()
  })
  const title = page.getByTestId('task-title')
  await title.fill('First edit')
  await title.press('Enter')
  await expect.poll(() => held.length).toBe(1)
  await title.fill('Second edit')
  await title.press('Enter')

  await page.getByRole('link', { name: 'Back to tasks' }).click()
  await expect(page.getByTestId('tasks-page')).toBeVisible({ timeout: PAGE_LOAD })
  await held[0]!.continue()

  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/tasks/projects/${projectId}/${task.id}`, { maxRetries: 1 })).json()).data
          .title
    )
    .toBe('Second edit')
})
