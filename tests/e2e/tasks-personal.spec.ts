import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * Personal tasks, My tasks, All projects and moving tasks (Stage 03B). Two projects with Tasks on in the seeded
 * workspace; the tests share them and run serially.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG_A = `e2e-personal-a-${RUN}`
const SLUG_B = `e2e-personal-b-${RUN}`

let projectA = ''
let projectB = ''
let myId = ''
const personalTaskIds: string[] = []
let member: WorkspaceMemberFixture | null = null

test.describe.configure({ mode: 'serial' })

async function login(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (projectA) {
    const response = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createProject(request: APIRequestContext, name: string, slug: string): Promise<string> {
  const created = await request.post('/api/projects', { data: { name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const on = await request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  return (await created.json()).data.project.id as string
}

async function createTask(request: APIRequestContext, space: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${space}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  const task = (await response.json()).data as { id: string; key: string; projectId: string | null }
  if (space === 'personal') personalTaskIds.push(task.id)
  return task
}

async function findPersonalTask(request: APIRequestContext, title: string) {
  const response = await request.get('/api/tasks/projects/personal')
  expect(response.ok(), await response.text()).toBeTruthy()
  return ((await response.json()).data as { id: string; key: string; title: string }[]).find((t) => t.title === title)
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    for (const id of personalTaskIds) await page.request.delete(`/api/tasks/projects/personal/${id}`)
    if (projectA) await deleteProjectViaApi(page.request, SLUG_A)
    if (projectB) await deleteProjectViaApi(page.request, SLUG_B)
  } finally {
    await page.close()
    if (member) await cleanupWorkspaceMember(member)
  }
})

test('N creates a personal task that shows on Personal tasks and My tasks', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the Personal, board and My tasks pages on first visit.
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  projectA = await createProject(page.request, `E2E Personal A ${RUN}`, SLUG_A)
  projectB = await createProject(page.request, `E2E Personal B ${RUN}`, SLUG_B)
  await login(page)
  myId = ((await (await page.request.get('/api/auth/session')).json()).data.user.id as string) || ''

  await page.goto('/tasks/personal', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('tasks-board')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByTestId('tasks-filter-assignee')).toHaveCount(0)
  // Tasks is on in a project the user can open, so You lists both entries.
  const sidebar = page.getByTestId('app-sidebar')
  await expect(sidebar.getByRole('link', { name: 'My tasks', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Personal tasks', exact: true })).toBeVisible()
  await expect(page.getByTestId('tasks-new')).toBeEnabled()

  await page.locator('body').press('n')
  const dialog = page.getByTestId('task-create-dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('task-create-destination')).toHaveCount(0)
  await page.getByTestId('task-create-title').fill(`Fix the server ${RUN}`)
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()

  const created = await findPersonalTask(page.request, `Fix the server ${RUN}`)
  expect(created?.key).toMatch(/^ME-\d+$/)
  personalTaskIds.push(created!.id)
  await expect(page.getByTestId(`task-card-${created!.key}`)).toBeVisible({ timeout: 30_000 })

  // From a project board, N offers Personal as a destination; the task does not land on the project board.
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-new')).toBeEnabled({ timeout: 30_000 })
  await page.locator('body').press('n')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-create-destination').selectOption('personal')
  await expect(page.getByTestId('task-create-assignee-' + myId)).toHaveCount(0)
  await page.getByTestId('task-create-title').fill(`Check the invoice ${RUN}`)
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()
  const second = await findPersonalTask(page.request, `Check the invoice ${RUN}`)
  expect(second?.key).toMatch(/^ME-\d+$/)
  personalTaskIds.push(second!.id)
  await expect(page.getByTestId('tasks-board')).not.toContainText(`Check the invoice ${RUN}`)

  await page.goto('/tasks/mine', { waitUntil: 'domcontentloaded' })
  const personalGroup = page.getByTestId('task-group-personal')
  await expect(personalGroup).toBeVisible({ timeout: 30_000 })
  await expect(personalGroup.getByTestId(`task-row-${created!.key}`)).toContainText(`Fix the server ${RUN}`)
  await expect(personalGroup.getByTestId(`task-row-${second!.key}`)).toBeVisible()
})

test('another workspace member and an admin cannot open each other personal tasks', async ({ page, browser }) => {
  await login(page)
  const mine = await createTask(page.request, 'personal', { title: `Owner private ${RUN}` })
  const memberContext = await browser.newContext()
  const memberPage = await memberContext.newPage()
  try {
    // Signing up signs that context in, so it happens in the member's own browser context.
    member = await createWorkspaceMember(memberPage.request)
    await loginViaProgrammaticPage(memberPage, { email: member.email, password: member.password })
    // By id in the personal space: the member's own space never holds it.
    await memberPage.goto(`/tasks/${mine.id}?project=personal`, { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-not-found')).toBeVisible({ timeout: 30_000 })
    // By key: ME-n always means the member's own task, and they have none.
    await memberPage.goto(`/tasks/${mine.key}`, { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-not-found')).toBeVisible({ timeout: 30_000 })
    expect((await memberPage.request.get(`/api/tasks/projects/personal/${mine.id}`)).status()).toBe(404)

    // The member's own personal task is closed to the workspace owner too.
    const theirs = await memberPage.request.post('/api/tasks/projects/personal', {
      data: { title: `Member private ${RUN}` },
    })
    expect(theirs.status(), await theirs.text()).toBe(201)
    const theirId = (await theirs.json()).data.id as string
    await page.goto(`/tasks/${theirId}?project=personal`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: 30_000 })
    expect((await page.request.get(`/api/tasks/projects/personal/${theirId}`)).status()).toBe(404)
  } finally {
    await memberContext.close()
  }
})

test('My tasks starts on assigned to me and filters by assignee, project and status', async ({ page }) => {
  await login(page)
  const assigned = await createTask(page.request, projectA, { title: `Assigned ${RUN}`, assigneeIds: [myId] })
  const unassigned = await createTask(page.request, projectA, { title: `Unassigned ${RUN}`, status: 'todo' })
  const personal = await createTask(page.request, 'personal', { title: `Mine only ${RUN}` })

  await page.goto('/tasks/mine', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-row-${personal.key}`)).toBeVisible()
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-group-${projectA}`)).toBeVisible()

  await page.getByTestId('my-tasks-filter-assignee').selectOption('none')
  await expect(page).toHaveURL(/assignee=none/)
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-row-${personal.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-filter-assignee').selectOption('anyone')
  await page.getByTestId('my-tasks-filter-project').selectOption('personal')
  await expect(page.getByTestId(`task-row-${personal.key}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-filter-project').selectOption(projectA)
  await page.getByTestId('my-tasks-filter-status').selectOption('todo')
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-group').selectOption('status')
  await expect(page.getByTestId('task-group-todo')).toBeVisible()
  await expect(page.getByTestId(`task-group-${projectA}`)).toHaveCount(0)

  // A row opens the task in its own project.
  await page.getByTestId(`task-row-link-${unassigned.key}`).click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${unassigned.key}\\?`))
  await expect(page.getByTestId('task-title')).toHaveValue(`Unassigned ${RUN}`, { timeout: 30_000 })
})

test('All projects shows every project tasks grouped by project, without personal tasks', async ({ page }) => {
  await login(page)
  const inA = await createTask(page.request, projectA, { title: `In A ${RUN}` })
  const inB = await createTask(page.request, projectB, { title: `In B ${RUN}` })
  const all = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
  expect(all.ok(), await all.text()).toBeTruthy()
  try {
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId(`task-group-${projectA}`).getByTestId(`task-row-${inA.key}`)).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByTestId(`task-group-${projectB}`).getByTestId(`task-row-${inB.key}`)).toBeVisible()
    await expect(page.getByTestId('task-group-personal')).toHaveCount(0)
    await expect(page.getByTestId('tasks-all-projects')).not.toContainText(`Fix the server ${RUN}`)
    // A combined list, not a board.
    await expect(page.getByTestId('tasks-view-board')).toHaveCount(0)

    // Opening a task keeps the session in All projects, so Back returns to the combined list.
    await page.getByTestId(`task-row-link-${inB.key}`).click()
    await expect(page.getByTestId('task-title')).toHaveValue(`In B ${RUN}`, { timeout: 30_000 })
    await page.getByRole('link', { name: 'Back to tasks' }).click()
    await expect(page).toHaveURL(/\/tasks$/)
    await expect(page.getByTestId(`task-group-${projectA}`)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId(`task-group-${projectB}`)).toBeVisible()
    const active = await (await page.request.get('/api/projects/active')).json()
    expect(active.data.scope).toBe('all')
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('a personal task moves into a project (old key redirects) and back', async ({ page }) => {
  await login(page)
  const personal = await createTask(page.request, 'personal', { title: `Round trip ${RUN}`, priority: 'high' })

  await page.goto(`/tasks/${personal.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: 30_000 })
  await expect(page.getByTestId('task-personal-note')).toBeVisible()
  await expect(page.getByTestId('task-epic')).toHaveCount(0)
  await expect(page.getByTestId('task-move-to-personal')).toHaveCount(0)
  // Typing @ explains that personal tasks cannot mention people.
  await page.getByTestId('task-description').click()
  await page.getByTestId('task-description').pressSequentially('@an')
  await expect(page.getByTestId('mention-note')).toBeVisible()
  await page.getByTestId('task-description').fill('')

  await page.getByTestId('task-move-to-project').click()
  await page.getByTestId('task-move-project-select').selectOption(projectA)
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/[A-Z0-9]+-\\d+\\?.*project=${projectA}`), { timeout: 30_000 })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: 30_000 })
  await expect(page.getByTestId('task-priority')).toHaveValue('high')
  const projectKey = new URL(page.url()).pathname.split('/').pop()!
  expect(projectKey).not.toBe(personal.key)

  // The old personal key leads to the new one, in the project the server found it in.
  await page.goto(`/tasks/${personal.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${projectKey}\\?project=${projectA}$`), { timeout: 30_000 })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: 30_000 })

  // And back: the creator may, after a confirmation saying who loses access.
  await page.getByTestId('task-move-to-personal').click()
  await expect(page.getByTestId('task-move-personal-warning')).toContainText('lose access')
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(/\/tasks\/ME-\d+/, { timeout: 30_000 })
  const backKey = new URL(page.url()).pathname.split('/').pop()!
  personalTaskIds.push(personal.id)
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: 30_000 })

  await page.goto(`/tasks/${projectKey}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${backKey}$`), { timeout: 30_000 })
  await expect(page.getByTestId('task-personal-note')).toBeVisible({ timeout: 30_000 })

  // A link that named the old project (from My tasks or All projects) follows the task too.
  await page.goto(`/tasks/${projectKey}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${backKey}$`), { timeout: 30_000 })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: 30_000 })
})
