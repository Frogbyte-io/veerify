import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import { loginViaProgrammaticPage } from './helpers/auth'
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
 * Moving a task between two projects of a workspace (Stage 10): the confirm dialog lists what will be dropped, the
 * task takes the target's key, its labels follow by name and the old key redirects.
 */
const RUN = Date.now()
const SLUG_A = `e2e-move-a-${RUN}`
const SLUG_B = `e2e-move-b-${RUN}`

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

let owner: TasksTestUser
let teammate: WorkspaceMemberFixture | null = null
let projectA = ''
let projectB = ''

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'move-projects')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId, teammate?.userId ?? ''],
  })
})

async function createProject(request: APIRequestContext, name: string, slug: string): Promise<string> {
  const created = await request.post('/api/projects', { data: { tools: ['feedbackEnabled'], name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const on = await request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  if (!on.ok()) await deleteProjectViaApi(request, slug)
  expect(on.ok(), await on.text()).toBeTruthy()
  return (await created.json()).data.project.id as string
}

async function post<T>(request: APIRequestContext, path: string, data: Record<string, unknown>): Promise<T> {
  const response = await request.post(path, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as T
}

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  const response = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

test('a task moves to another project after a confirm that lists what is dropped; labels follow by name', async ({
  page,
}) => {
  test.slow()
  await loginViaProgrammaticPage(page, owner)
  projectA = await createProject(page.request, `Move Alpha ${RUN}`, SLUG_A)
  projectB = await createProject(page.request, `Move Beta ${RUN}`, SLUG_B)
  // A teammate who can open Alpha (workspace access) but not Beta (restricted, no project membership).
  teammate = await createWorkspaceMember(page.request, { organizationId: owner.organizationId })
  await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, projectB))
  await login(page)

  const api = (projectId: string, path = '') => `/api/tasks/projects/${projectId}${path}`
  const ui = await post<{ id: string }>(page.request, api(projectA, '/labels'), { name: 'UI' })
  const zeta = await post<{ id: string }>(page.request, api(projectA, '/labels'), { name: 'Zeta' })
  await post(page.request, api(projectB, '/labels'), { name: 'ui' })
  const epic = await post<{ id: string }>(page.request, api(projectA, '/epics'), { title: `Launch ${RUN}` })
  const created = await post<{ id: string; key: string }>(page.request, api(projectA), {
    title: `Moving task ${RUN}`,
    priority: 'high',
    labelIds: [ui.id, zeta.id],
    epicId: epic.id,
    assigneeIds: [teammate.userId],
  })

  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Moving task ${RUN}`, { timeout: PAGE_LOAD })
  await page.getByTestId('task-move').click()
  const destination = page.getByTestId('task-move-destination')
  await expect(destination).toBeVisible()
  // The other project of the workspace comes first; No project (made on first use) and Personal tasks follow.
  await expect(destination).toHaveValue(projectB)
  await expect(destination.locator('option')).toHaveText([`Move Beta ${RUN}`, 'No project', 'Personal tasks'])
  const drops = page.getByTestId('task-move-drops')
  await expect(drops).toContainText(`The epic "Launch ${RUN}" is removed`)
  await expect(drops).toContainText('cannot open')
  await expect(drops).toContainText('and will be unassigned')
  await expect(drops).toContainText('"Zeta"')
  await expect(drops).not.toContainText('"UI"')
  // Personal shows its own warning instead; back to the project shows the preview again.
  await destination.selectOption('personal')
  await expect(page.getByTestId('task-move-personal-warning')).toContainText('lose access')
  await destination.selectOption(projectB)
  await expect(drops).toBeVisible()

  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/[A-Z0-9]+-\\d+\\?.*project=${projectB}`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Moving task ${RUN}`, { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-priority')).toHaveValue('high')
  const newKey = new URL(page.url()).pathname.split('/').pop()!
  expect(newKey).not.toBe(created.key)
  // Labels followed by name: Beta's "ui" chip, no "Zeta".
  const labels = page.getByTestId('task-labels')
  await expect(labels.getByTestId('task-label-chip-ui')).toBeVisible()
  await expect(labels.getByTestId('task-label-chip-Zeta')).toHaveCount(0)
  await expect(page.getByTestId('task-activity-moved_to_project')).toContainText(
    `moved it from Move Alpha ${RUN} (${created.key}) to Move Beta ${RUN} (${newKey})`
  )
  // The removed teammate is named, though Beta's member list no longer has them.
  const teammateName = `E2E Member ${teammate.email.replace(/^e2e-member-/, '').split('@')[0]}`
  await expect(page.getByTestId('task-activity-moved_to_project')).toContainText(`unassigning ${teammateName}`)

  // The old key, with or without the old project in the link, opens the task under its new key.
  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${newKey}\\?project=${projectB}$`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-title')).toHaveValue(`Moving task ${RUN}`, { timeout: PAGE_LOAD })
  await page.goto(`/tasks/${created.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(new RegExp(`/tasks/${newKey}\\?project=${projectB}$`), { timeout: PAGE_LOAD })
})

test('a task with nothing to drop says everything comes along', async ({ page }) => {
  await login(page)
  const created = await post<{ id: string; key: string }>(page.request, `/api/tasks/projects/${projectA}`, {
    title: `Simple ${RUN}`,
  })
  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Simple ${RUN}`, { timeout: PAGE_LOAD })
  await page.getByTestId('task-move').click()
  await expect(page.getByTestId('task-move-keeps-all')).toBeVisible()
  await expect(page.getByTestId('task-move-drops')).toHaveCount(0)
})

test('when the project list cannot load, the dialog says so, picks nothing and retries', async ({ page }) => {
  await login(page)
  const created = await post<{ id: string; key: string }>(page.request, `/api/tasks/projects/${projectA}`, {
    title: `Offline ${RUN}`,
  })
  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Offline ${RUN}`, { timeout: PAGE_LOAD })
  let fail = true
  await page.route('**/api/tasks/mine**', (route) =>
    fail ? route.fulfill({ status: 500, body: '{}' }) : route.continue()
  )
  await page.getByTestId('task-move').click()
  await expect(page.getByTestId('task-move-projects-error')).toBeVisible()
  await expect(page.getByTestId('task-move-destination')).toHaveValue('')
  await expect(page.getByTestId('task-move-confirm')).toBeDisabled()
  fail = false
  await page.getByTestId('task-move-projects-retry').click()
  await expect(page.getByTestId('task-move-destination')).toHaveValue(projectB)
  await expect(page.getByTestId('task-move-keeps-all')).toBeVisible()
  await expect(page.getByTestId('task-move-confirm')).toBeEnabled()
})

test('if what the move drops changes after the preview, the dialog shows the new list and moves on the second confirm', async ({
  page,
}) => {
  await login(page)
  const api = (projectId: string, path = '') => `/api/tasks/projects/${projectId}${path}`
  const name = `Ops ${RUN}`
  const source = await post<{ id: string }>(page.request, api(projectA, '/labels'), { name })
  const target = await post<{ id: string }>(page.request, api(projectB, '/labels'), { name: name.toLowerCase() })
  const created = await post<{ id: string; key: string }>(page.request, api(projectA), {
    title: `Changing plan ${RUN}`,
    labelIds: [source.id],
  })
  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Changing plan ${RUN}`, { timeout: PAGE_LOAD })
  await page.getByTestId('task-move').click()
  await expect(page.getByTestId('task-move-keeps-all')).toBeVisible()

  // Someone deletes Beta's matching label while the dialog is open.
  const removed = await page.request.delete(api(projectB, `/labels/${target.id}`))
  expect(removed.ok(), await removed.text()).toBeTruthy()

  await page.getByTestId('task-move-confirm').click()
  const drops = page.getByTestId('task-move-drops')
  await expect(drops).toContainText(`"${name}"`)
  // Still on the old key: nothing moved yet.
  await expect(page).toHaveURL(new RegExp(`/tasks/${created.key}`))
  await expect(page.getByTestId('task-move-confirm')).toBeEnabled()
  await page.getByTestId('task-move-confirm').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/[A-Z0-9]+-\\d+\\?.*project=${projectB}`), { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-labels').getByTestId(`task-label-chip-${name}`)).toHaveCount(0)
})

test('a project list from an earlier opening of the dialog does not change a later choice', async ({ page }) => {
  await login(page)
  const created = await post<{ id: string; key: string }>(page.request, `/api/tasks/projects/${projectA}`, {
    title: `Reopened ${RUN}`,
  })
  await page.goto(`/tasks/${created.key}?project=${projectA}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-title')).toHaveValue(`Reopened ${RUN}`, { timeout: PAGE_LOAD })
  let calls = 0
  let releaseFirst!: () => void
  const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve))
  await page.route('**/api/tasks/mine**', async (route) => {
    calls += 1
    if (calls === 1) await firstHeld
    await route.continue()
  })
  await page.getByTestId('task-move').click()
  await page.keyboard.press('Escape')
  await page.getByTestId('task-move').click()
  const destination = page.getByTestId('task-move-destination')
  await expect(destination).toHaveValue(projectB)
  await destination.selectOption('personal')
  // Wait for the held first answer itself, registered before it is let go.
  const firstAnswer = page.waitForResponse((response) => response.url().includes('/api/tasks/mine'))
  releaseFirst()
  await firstAnswer
  await expect(destination).toHaveValue('personal')
  await expect(page.getByTestId('task-move-personal-warning')).toBeVisible()
})
