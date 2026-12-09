import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { member } from '../../server/database/schema/auth'
import { taskCounter } from '../../server/database/schema/tasks'
import { getPlaywrightBaseURL, loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { deleteProjectViaApi } from './helpers/projects'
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
 * Personal tasks, My tasks, All projects and moving tasks (Stage 03B). Two projects with Tasks on in this file's own
 * workspace; the tests share them and run serially.
 */
const RUN = Date.now()
const SLUG_A = `e2e-personal-a-${RUN}`
const SLUG_B = `e2e-personal-b-${RUN}`

let projectA = ''
let projectB = ''
let myId = ''
let otherMember: WorkspaceMemberFixture | null = null
let phoneUser: WorkspaceMemberFixture | null = null
let otherOrgId = ''
let phoneOrgId = ''

// API reads pass `maxRetries: 1`: Playwright then retries only ECONNRESET, a keep-alive socket the server closed
// just as it was reused under parallel load. Writes never retry.

// The Tasks spec files run in parallel against one dev server, so each step is slower than alone.
test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser

// This file's own user and workspace: spec files run in parallel and must not share a user's active workspace.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'personal')
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (projectA) {
    const response = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createProject(request: APIRequestContext, name: string, slug: string): Promise<string> {
  const created = await request.post('/api/projects', { data: { name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const on = await request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  // Not recorded by the caller yet: a failed setup removes the project itself.
  if (!on.ok()) await deleteProjectViaApi(request, slug)
  expect(on.ok(), await on.text()).toBeTruthy()
  return (await created.json()).data.project.id as string
}

async function createTask(request: APIRequestContext, space: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${space}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  const task = (await response.json()).data as { id: string; key: string; projectId: string | null }
  return task
}

async function findPersonalTask(request: APIRequestContext, title: string) {
  const response = await request.get('/api/tasks/projects/personal', { maxRetries: 1 })
  expect(response.ok(), await response.text()).toBeTruthy()
  return ((await response.json()).data as { id: string; key: string; title: string }[]).find((t) => t.title === title)
}

test.afterAll(async () => {
  if (!owner) return
  // Hard deletes: this file's workspaces (projects, tasks, views, inbox rows) and users (personal tasks too).
  await cleanupTasksTestUsers({
    organizationIds: [...(await testUserOrganizationIds(owner.userId)), phoneOrgId],
    userIds: [owner.userId, otherMember?.userId ?? '', phoneUser?.userId ?? ''],
  })
})

test('N creates a personal task that shows on Personal tasks and My tasks', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the Personal, board and My tasks pages on first visit.
  test.slow()
  await loginViaProgrammaticPage(page, owner)
  projectA = await createProject(page.request, `E2E Personal A ${RUN}`, SLUG_A)
  projectB = await createProject(page.request, `E2E Personal B ${RUN}`, SLUG_B)
  await login(page)
  myId = ((await (await page.request.get('/api/auth/session', { maxRetries: 1 })).json()).data.user.id as string) || ''

  await page.goto('/tasks/personal', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('tasks-board')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-filter-assignee')).toHaveCount(0)
  // Tasks is on in a project the user can open, so You lists both entries.
  const sidebar = page.getByTestId('app-sidebar')
  await expect(sidebar.getByRole('link', { name: 'My tasks', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Personal tasks', exact: true })).toBeVisible()
  await expect(page.getByTestId('tasks-new')).toBeEnabled()

  await page.locator('body').press('n')
  const dialog = page.getByTestId('task-create-dialog')
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('task-create-project')).toHaveValue('personal')
  await page.getByTestId('task-create-title').fill(`Fix the server ${RUN}`)
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()

  const created = await findPersonalTask(page.request, `Fix the server ${RUN}`)
  expect(created?.key).toMatch(/^ME-\d+$/)
  await expect(page.getByTestId(`task-card-${created!.key}`)).toBeVisible({ timeout: PAGE_LOAD })

  // From a project board, N offers Personal in the Project field; the task does not land on the project board.
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-new')).toBeEnabled({ timeout: PAGE_LOAD })
  await page.locator('body').press('n')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-create-project').selectOption('personal')
  await expect(page.getByTestId('task-create-assignee-' + myId)).toHaveCount(0)
  await page.getByTestId('task-create-title').fill(`Check the invoice ${RUN}`)
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()
  const second = await findPersonalTask(page.request, `Check the invoice ${RUN}`)
  expect(second?.key).toMatch(/^ME-\d+$/)
  await expect(page.getByTestId('tasks-board')).not.toContainText(`Check the invoice ${RUN}`)

  await page.goto('/tasks/mine', { waitUntil: 'domcontentloaded' })
  const personalGroup = page.getByTestId('task-group-personal')
  await expect(personalGroup).toBeVisible({ timeout: PAGE_LOAD })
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
    otherMember = await createWorkspaceMember(memberPage.request, { organizationId: owner.organizationId })
    await loginViaProgrammaticPage(memberPage, { email: otherMember.email, password: otherMember.password })
    // By id in the personal space: the member's own space never holds it.
    await memberPage.goto(`/tasks/${mine.id}?project=personal`, { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
    // By key: ME-n always means the member's own task, and they have none.
    await memberPage.goto(`/tasks/${mine.key}`, { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
    expect((await memberPage.request.get(`/api/tasks/projects/personal/${mine.id}`, { maxRetries: 1 })).status()).toBe(
      404
    )

    // The member's own personal task is closed to the workspace owner too.
    const theirs = await memberPage.request.post('/api/tasks/projects/personal', {
      data: { title: `Member private ${RUN}` },
    })
    expect(theirs.status(), await theirs.text()).toBe(201)
    const theirId = (await theirs.json()).data.id as string
    await page.goto(`/tasks/${theirId}?project=personal`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-not-found')).toBeVisible({ timeout: PAGE_LOAD })
    expect((await page.request.get(`/api/tasks/projects/personal/${theirId}`, { maxRetries: 1 })).status()).toBe(404)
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
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${personal.key}`)).toBeVisible()
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-group-${projectA}`)).toBeVisible()

  await page.getByTestId('my-tasks-filter-assignee').selectOption('none')
  await expect(page).toHaveURL(/assignee=none/)
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${personal.key}`)).toHaveCount(0)
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-filter-assignee').selectOption('anyone')
  await page.getByTestId('my-tasks-filter-project').selectOption('personal')
  await expect(page.getByTestId(`task-row-${personal.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-filter-project').selectOption(projectA)
  await page.getByTestId('my-tasks-filter-status').selectOption('todo')
  await expect(page.getByTestId(`task-row-${unassigned.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-row-${assigned.key}`)).toHaveCount(0)

  await page.getByTestId('my-tasks-group').selectOption('status')
  await expect(page.getByTestId('task-group-todo')).toBeVisible()
  await expect(page.getByTestId(`task-group-${projectA}`)).toHaveCount(0)

  // A row opens the task in its own project.
  await page.getByTestId(`task-row-link-${unassigned.key}`).click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${unassigned.key}\\?`))
  await expect(page.getByTestId('task-title')).toHaveValue(`Unassigned ${RUN}`, { timeout: PAGE_LOAD })
})

test('All projects shows every project tasks grouped by project, without personal tasks', async ({ page }) => {
  await login(page)
  const inA = await createTask(page.request, projectA, { title: `In A ${RUN}` })
  const inB = await createTask(page.request, projectB, { title: `In B ${RUN}` })
  const all = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
  expect(all.ok(), await all.text()).toBeTruthy()
  try {
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId(`task-group-${projectA}`).getByTestId(`task-row-${inA.key}`)).toBeVisible({
      timeout: PAGE_LOAD,
    })
    await expect(page.getByTestId(`task-group-${projectB}`).getByTestId(`task-row-${inB.key}`)).toBeVisible()
    await expect(page.getByTestId('task-group-personal')).toHaveCount(0)
    await expect(page.getByTestId('tasks-all-projects')).not.toContainText(`Fix the server ${RUN}`)
    // A combined list, not a board.
    await expect(page.getByTestId('tasks-view-board')).toHaveCount(0)

    // Opening a task keeps the session in All projects, so Back returns to the combined list.
    await page.getByTestId(`task-row-link-${inB.key}`).click()
    await expect(page.getByTestId('task-title')).toHaveValue(`In B ${RUN}`, { timeout: PAGE_LOAD })
    await page.getByRole('link', { name: 'Back to tasks' }).click()
    await expect(page).toHaveURL(/\/tasks$/)
    await expect(page.getByTestId(`task-group-${projectA}`)).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId(`task-group-${projectB}`)).toBeVisible()
    const active = await (await page.request.get('/api/projects/active', { maxRetries: 1 })).json()
    expect(active.data.scope).toBe('all')
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('a personal task moves into a project (old key redirects) and back', async ({ page }) => {
  // Two moves, five page visits and redirects: more than one test's usual time when the suites run in parallel.
  test.slow()
  await login(page)
  const personal = await createTask(page.request, 'personal', { title: `Round trip ${RUN}`, priority: 'high' })

  await page.goto(`/tasks/${personal.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-personal-note')).toBeVisible()
  await expect(page.getByTestId('task-epic')).toHaveCount(0)
  await expect(page.getByTestId('task-move')).toHaveCount(0)
  // Typing @ explains that personal tasks cannot mention people.
  await page.getByTestId('task-description').click()
  await page.getByTestId('task-description').pressSequentially('@an')
  await expect(page.getByTestId('mention-note')).toBeVisible()
  // Escape closes the note like the picker it stands in for.
  await page.getByTestId('task-description').press('Escape')
  await expect(page.getByTestId('mention-note')).toHaveCount(0)
  await page.getByTestId('task-description').fill('')

  await page.getByTestId('task-move-to-project').click()
  await page.getByTestId('task-move-project-select').selectOption(projectA)
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/[A-Z0-9]+-\\d+\\?.*project=${projectA}`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-priority')).toHaveValue('high')
  const projectKey = new URL(page.url()).pathname.split('/').pop()!
  expect(projectKey).not.toBe(personal.key)

  // The old personal key leads to the new one, in the project the server found it in.
  await page.goto(`/tasks/${personal.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${projectKey}\\?project=${projectA}$`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: PAGE_LOAD })

  // And back: the creator may, after a confirmation saying who loses access.
  await page.getByTestId('task-move').click()
  await page.getByTestId('task-move-destination').selectOption('personal')
  await expect(page.getByTestId('task-move-personal-warning')).toContainText('lose access')
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(/\/tasks\/ME-\d+/, { timeout: PAGE_LOAD })
  const backKey = new URL(page.url()).pathname.split('/').pop()!
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: PAGE_LOAD })

  await page.goto(`/tasks/${projectKey}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${backKey}$`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-personal-note')).toBeVisible({ timeout: PAGE_LOAD })

  // A link that named the old project (from My tasks or All projects) follows the task too.
  await page.goto(`/tasks/${projectKey}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${backKey}$`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Round trip ${RUN}`, { timeout: PAGE_LOAD })
})

test('a link naming the old project follows a task that moved to the same key in another workspace', async ({
  page,
}) => {
  await login(page)
  const keyA = (await (await page.request.get(`/api/tasks/projects/${projectA}/settings`, { maxRetries: 1 })).json())
    .data.key as string
  const task = await createTask(page.request, projectA, { title: `Travels ${RUN}` })
  const number = Number(task.key.split('-').pop())

  // Workspace B (this file's user owns it) with a Tasks project using the same key.
  const org = await page.request.post('/api/orgs', {
    data: { name: `E2E Tasks B ${RUN}`, slug: `e2e-tasks-ws-${RUN}` },
  })
  expect(org.status(), await org.text()).toBe(201)
  otherOrgId = (await org.json()).data.id as string
  const projectInB = await createProject(page.request, `E2E Elsewhere ${RUN}`, `e2e-elsewhere-${RUN}`)
  const keyed = await page.request.put(`/api/tasks/projects/${projectInB}/settings`, { data: { key: keyA } })
  expect(keyed.ok(), await keyed.text()).toBeTruthy()
  // The task takes the same number there, so only the project tells the two keys apart.
  await db.insert(taskCounter).values({ projectId: projectInB, nextNumber: number })

  // Registered first, so teardown still finds the task if it is left in Personal by a failed move below.
  const toPersonal = await page.request.post(`/api/tasks/projects/${projectA}/${task.id}/transfer`, {
    data: { to: 'personal' },
  })
  expect(toPersonal.ok(), await toPersonal.text()).toBeTruthy()
  const toB = await page.request.post(`/api/tasks/projects/personal/${task.id}/transfer`, { data: { to: projectInB } })
  expect(toB.ok(), await toB.text()).toBeTruthy()
  expect((await toB.json()).data.key).toBe(task.key)

  // Back in workspace A, the link from before the move (key and project A) leads to the task in B.
  await login(page)
  await page.goto(`/tasks/${task.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.key}\\?project=${projectInB}$`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Travels ${RUN}`, { timeout: PAGE_LOAD })
  const active = await (await page.request.get('/api/projects/active', { maxRetries: 1 })).json()
  expect(active.data.organization.id).toBe(otherOrgId)
  expect(active.data.project.id).toBe(projectInB)
  await login(page)
})

test('on a phone, My tasks and Personal tasks follow the Tasks tool switch', async ({ browser }) => {
  // A new user whose only workspace and project are their own, so nothing else has Tasks on.
  const context = await browser.newContext({ baseURL: getPlaywrightBaseURL(), viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  try {
    phoneUser = await createWorkspaceMember(page.request, { organizationId: owner.organizationId })
    await db.delete(member).where(eq(member.id, phoneUser.memberId))
    await loginViaProgrammaticPage(page, { email: phoneUser.email, password: phoneUser.password })
    const org = await page.request.post('/api/orgs', { data: { name: `E2E Phone ${RUN}`, slug: `e2e-phone-${RUN}` } })
    expect(org.status(), await org.text()).toBe(201)
    phoneOrgId = (await org.json()).data.id as string
    const created = await page.request.post('/api/projects', {
      data: { name: `Phone ${RUN}`, slug: `e2e-phone-p-${RUN}` },
    })
    expect(created.status(), await created.text()).toBe(201)
    const phoneProject = (await created.json()).data.project.id as string
    await page.request.post('/api/projects/active', { data: { projectId: phoneProject } })

    const more = page.getByTestId('mobile-more-sheet')
    const myTasks = more.getByTestId('mobile-more-link-/tasks/mine')
    const personal = more.getByTestId('mobile-more-link-/tasks/personal')
    const tasksSwitch = page.getByRole('switch', { name: 'Tasks', exact: true })
    const openMore = async () => {
      await page.keyboard.press('Escape')
      await page.getByTestId('mobile-tab-more').click()
      await expect(more).toBeVisible()
    }

    await page.goto('/project/settings?tab=tools', { waitUntil: 'domcontentloaded' })
    await expect(tasksSwitch).toBeVisible({ timeout: PAGE_LOAD })
    await openMore()
    await expect(myTasks).toHaveCount(0)
    await expect(personal).toHaveCount(0)

    await page.keyboard.press('Escape')
    await tasksSwitch.click()
    await expect(tasksSwitch).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })
    await openMore()
    await expect(myTasks).toBeVisible({ timeout: 15_000 })
    await expect(personal).toBeVisible()

    await page.keyboard.press('Escape')
    await tasksSwitch.click()
    await page.getByRole('button', { name: 'Disable' }).click()
    await expect(tasksSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 })
    await openMore()
    await expect(myTasks).toHaveCount(0, { timeout: 15_000 })
    await expect(personal).toHaveCount(0)

    await page.keyboard.press('Escape')
    await tasksSwitch.click()
    await expect(tasksSwitch).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 })
    await openMore()
    await expect(myTasks).toBeVisible({ timeout: 15_000 })
    await expect(personal).toBeVisible()
  } finally {
    await context.close()
  }
})
