import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { member, organization } from '../../server/database/schema/auth'
import { taskView } from '../../server/database/schema/tasks'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { deleteProjectViaApi } from './helpers/projects'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * Saved views (Stage 04A): tabs on the project board, All projects and My tasks; private and shared views; who may
 * change a shared one. Two projects with Tasks on in the seeded workspace; the tests share them and run serially.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG_A = `e2e-views-a-${RUN}`
const SLUG_B = `e2e-views-b-${RUN}`

let projectA = ''
let projectB = ''
let privateViewId = ''
let sharedViewId = ''
let highKey = ''
let bugKey = ''
let lowKey = ''
// Views outside the two projects (All projects, My tasks) are removed by id; project views go with the projects.
const workspaceViewIds: string[] = []
let otherMember: WorkspaceMemberFixture | null = null
let singleUser: WorkspaceMemberFixture | null = null
// Workspaces made here go with their projects and views.
const orgIds: string[] = []

test.describe.configure({ mode: 'serial' })

async function login(page: Page, credentials = { email: TEST_EMAIL, password: TEST_PASSWORD }) {
  await loginViaProgrammaticPage(page, credentials)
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

async function createTask(request: APIRequestContext, projectId: string, data: Record<string, unknown>) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

/** Saves the current setup with "+ View" and returns the new view's id (from the URL). */
async function saveView(page: Page, name: string, visibility: 'private' | 'workspace') {
  await page.getByTestId('task-view-add').click()
  const dialog = page.getByTestId('task-view-dialog')
  await expect(dialog).toBeVisible()
  await page.getByTestId('task-view-name').fill(name)
  await page.getByTestId(`task-view-visibility-${visibility}`).check()
  await page.getByTestId('task-view-submit').click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBeTruthy()
  return new URL(page.url()).searchParams.get('view') as string
}

function viewParams(page: Page) {
  return Object.fromEntries(new URL(page.url()).searchParams.entries())
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectA) await deleteProjectViaApi(page.request, SLUG_A)
    if (projectB) await deleteProjectViaApi(page.request, SLUG_B)
  } finally {
    await page.close()
    if (workspaceViewIds.length) await db.delete(taskView).where(inArray(taskView.id, workspaceViewIds))
    if (otherMember) await cleanupWorkspaceMember(otherMember)
    if (singleUser) await cleanupWorkspaceMember(singleUser)
    if (orgIds.length) await db.delete(organization).where(inArray(organization.id, orgIds))
  }
})

test('saves a private view and a shared one on the project board', async ({ page }) => {
  // Often the first test on a cold dev server: it compiles the board on first visit.
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  projectA = await createProject(page.request, `E2E Views A ${RUN}`, SLUG_A)
  projectB = await createProject(page.request, `E2E Views B ${RUN}`, SLUG_B)
  await login(page)
  highKey = (await createTask(page.request, projectA, { title: `High ${RUN}`, priority: 'high', type: 'task' })).key
  bugKey = (await createTask(page.request, projectA, { title: `Bug ${RUN}`, priority: 'low', type: 'bug' })).key
  lowKey = (await createTask(page.request, projectA, { title: `Low ${RUN}`, priority: 'low', type: 'task' })).key

  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  await expect(page.getByTestId('task-view-tabs')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByTestId('task-view-tab-default')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId(`task-card-${lowKey}`)).toBeVisible({ timeout: 30_000 })

  await page.getByTestId('tasks-filter-priority').selectOption('high')
  await expect(page.getByTestId(`task-card-${lowKey}`)).toHaveCount(0, { timeout: 30_000 })
  privateViewId = await saveView(page, `High ${RUN}`, 'private')
  // The saved view is open and unchanged: the URL names only the view.
  await expect.poll(() => viewParams(page)).toEqual({ view: privateViewId })
  await expect(page.getByTestId(`task-view-tab-${privateViewId}`)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('task-view-reset')).toHaveCount(0)

  await page.getByTestId('task-view-tab-default').click()
  await expect(page.getByTestId(`task-card-${lowKey}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('tasks-filter-priority')).toHaveValue('')
  await page.getByTestId('tasks-filter-type').selectOption('bug')
  await expect(page.getByTestId(`task-card-${lowKey}`)).toHaveCount(0, { timeout: 30_000 })
  sharedViewId = await saveView(page, `Bugs ${RUN}`, 'workspace')

  // Switching tabs applies each view's filters.
  await page.getByTestId(`task-view-tab-${privateViewId}`).click()
  await expect(page.getByTestId(`task-card-${highKey}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-card-${bugKey}`)).toHaveCount(0)
  await page.getByTestId(`task-view-tab-${sharedViewId}`).click()
  await expect(page.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-card-${highKey}`)).toHaveCount(0)
  await expect(page.getByTestId('tasks-filter-type')).toHaveValue('bug')
})

test('Reset brings back the view after a local change', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=${sharedViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('tasks-filter-type').selectOption('')
  await expect(page.getByTestId(`task-card-${lowKey}`)).toBeVisible({ timeout: 30_000 })
  // The change is the viewer's own: the URL keeps the view plus the cleared filter.
  await expect.poll(() => viewParams(page)).toEqual({ view: sharedViewId, type: '' })
  await expect(page.getByTestId('task-view-reset')).toBeVisible()
  await expect(page.getByTestId('task-view-save')).toBeVisible()

  await page.getByTestId('task-view-reset').click()
  await expect(page.getByTestId('tasks-filter-type')).toHaveValue('bug')
  await expect(page.getByTestId(`task-card-${lowKey}`)).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(() => viewParams(page)).toEqual({ view: sharedViewId })
  await expect(page.getByTestId('task-view-reset')).toHaveCount(0)
})

test('a second member sees only the shared view, cannot save it, and duplicates it', async ({ page, browser }) => {
  const memberContext = await browser.newContext()
  const memberPage = await memberContext.newPage()
  try {
    // Signing up signs that context in, so it happens in the member's own browser context.
    otherMember = await createWorkspaceMember(memberPage.request)
    await login(memberPage, { email: otherMember.email, password: otherMember.password })

    await memberPage.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByTestId(`task-view-tab-${sharedViewId}`)).toBeVisible({ timeout: 30_000 })
    await expect(memberPage.getByTestId(`task-view-tab-${privateViewId}`)).toHaveCount(0)
    expect((await memberPage.request.get(`/api/tasks/views/${privateViewId}`)).status()).toBe(404)
    expect(
      (await memberPage.request.patch(`/api/tasks/views/${sharedViewId}`, { data: { name: 'Taken' } })).status()
    ).toBe(403)
    expect((await memberPage.request.delete(`/api/tasks/views/${sharedViewId}`)).status()).toBe(403)

    // A link to someone's private view falls back to the default tab.
    await memberPage.goto(`/tasks?view=${privateViewId}`, { waitUntil: 'domcontentloaded' })
    await expect(memberPage.getByText('This view is not available')).toBeVisible({ timeout: 30_000 })
    await expect(memberPage.getByTestId('task-view-tab-default')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => new URL(memberPage.url()).searchParams.get('view')).toBeNull()

    await memberPage.getByTestId(`task-view-tab-${sharedViewId}`).click()
    await expect(memberPage.getByTestId(`task-view-tab-${sharedViewId}`)).toHaveAttribute('aria-selected', 'true')
    await expect(memberPage.getByTestId('tasks-filter-type')).toHaveValue('bug')
    await expect(memberPage.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
    await expect(memberPage.getByTestId('task-view-edit')).toHaveCount(0)
    await memberPage.getByTestId('tasks-filter-priority').selectOption('low')
    await expect(memberPage.getByTestId('task-view-readonly')).toHaveText('Duplicate to save your own')
    await expect(memberPage.getByTestId('task-view-save')).toHaveCount(0)

    await memberPage.getByTestId('task-view-duplicate').click()
    await expect(memberPage.getByTestId('task-view-name')).toHaveValue(`Copy of Bugs ${RUN}`)
    await memberPage.getByTestId('task-view-submit').click()
    await expect(memberPage.getByTestId('task-view-dialog')).toBeHidden()
    await expect.poll(() => new URL(memberPage.url()).searchParams.get('view')).not.toBe(sharedViewId)
    const copyId = new URL(memberPage.url()).searchParams.get('view') as string
    await expect(memberPage.getByTestId(`task-view-tab-${copyId}`)).toHaveAttribute('aria-selected', 'true')
    // The copy keeps the member's change and is theirs to save.
    await expect(memberPage.getByTestId('tasks-filter-priority')).toHaveValue('low')
    await memberPage.getByTestId('tasks-filter-type').selectOption('task')
    await expect(memberPage.getByTestId('task-view-save')).toBeVisible()
    await memberPage.getByTestId('task-view-save').click()
    await expect(memberPage.getByTestId('task-view-reset')).toHaveCount(0)
    const copy = (await (await memberPage.request.get(`/api/tasks/views/${copyId}`)).json()).data
    expect(copy).toMatchObject({ visibility: 'private', canEdit: true })
    expect(copy.config.filters).toMatchObject({ type: 'task', priority: 'low' })

    // The owner never sees the member's private copy.
    await login(page)
    expect((await page.request.get(`/api/tasks/views/${copyId}`)).status()).toBe(404)
  } finally {
    await memberContext.close()
  }
})

test('?view= deep links open the view on the board, All projects and My tasks', async ({ page }) => {
  // Visits three pages and switches project and scope twice: more than one test's usual time.
  test.slow()
  await login(page)
  await page.goto(`/tasks?view=${sharedViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-view-tab-${sharedViewId}`)).toHaveAttribute('aria-selected', 'true', {
    timeout: 30_000,
  })
  await expect(page.getByTestId('tasks-filter-type')).toHaveValue('bug')
  await expect(page.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`task-card-${lowKey}`)).toHaveCount(0)

  // The link carries no project: from another project it opens the view's own.
  const toB = await page.request.post('/api/projects/active', { data: { projectId: projectB } })
  expect(toB.ok(), await toB.text()).toBeTruthy()
  await page.goto(`/tasks?view=${sharedViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-view-tab-${sharedViewId}`)).toHaveAttribute('aria-selected', 'true', {
    timeout: 30_000,
  })
  await expect(page.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
  const active = await (await page.request.get('/api/projects/active')).json()
  expect(active.data.project?.id ?? active.data.projectId).toBe(projectA)

  const mine = await page.request.post('/api/tasks/views', {
    data: {
      scope: 'mine',
      name: `Low anywhere ${RUN}`,
      config: { filters: { assignee: 'anyone', project: projectA, status: 'backlog' } },
    },
  })
  expect(mine.status(), await mine.text()).toBe(201)
  const mineId = (await mine.json()).data.id as string
  workspaceViewIds.push(mineId)
  // My tasks views belong to the active workspace; the page lists that workspace's views.
  const listed = await page.request.get('/api/tasks/views?scope=mine')
  const listedIds = ((await listed.json()).data as { id: string }[]).map((view) => view.id)
  expect(listedIds, `created in ${(await mine.json()).data.organizationId}`).toContain(mineId)
  await page.goto(`/tasks/mine?view=${mineId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-view-tab-${mineId}`)).toHaveAttribute('aria-selected', 'true', {
    timeout: 30_000,
  })
  await expect(page.getByTestId('my-tasks-filter-assignee')).toHaveValue('anyone')
  await expect(page.getByTestId(`task-row-${lowKey}`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('task-view-tab-default')).toHaveText('Assigned to me')

  const all = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
  expect(all.ok(), await all.text()).toBeTruthy()
  try {
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('task-view-tab-default')).toHaveText('All projects')
    await expect(page.getByTestId(`task-row-${lowKey}`)).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('tasks-all-filter-priority').selectOption('high')
    await expect(page).toHaveURL(/priority=high/)
    await expect(page.getByTestId(`task-row-${lowKey}`)).toHaveCount(0, { timeout: 30_000 })
    const allViewId = await saveView(page, `All high ${RUN}`, 'private')
    workspaceViewIds.push(allViewId)

    // From a single project, a link to an All projects view opens All projects with that view.
    const single = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(single.ok(), await single.text()).toBeTruthy()
    await page.goto(`/tasks?view=${allViewId}`, { waitUntil: 'domcontentloaded' })
    // Reads the view, switches the session to All projects and reloads the context first.
    await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId(`task-view-tab-${allViewId}`)).toHaveAttribute('aria-selected', 'true', {
      timeout: 30_000,
    })
    await expect(page.getByTestId('tasks-all-filter-priority')).toHaveValue('high')
    await expect(page.getByTestId(`task-row-${highKey}`)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId(`task-row-${lowKey}`)).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('view')).toBe(allViewId)
    expect((await (await page.request.get('/api/projects/active')).json()).data.scope).toBe('all')
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('the creator saves changes, renames, re-shares and deletes a view', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=${sharedViewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-card-${bugKey}`)).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('tasks-view-list').click()
  await expect(page.getByTestId('tasks-list')).toBeVisible()
  await page.getByTestId('task-view-save').click()
  await expect(page.getByTestId('task-view-reset')).toHaveCount(0, { timeout: 30_000 })
  // Saved: the URL goes back to naming only the view.
  await expect.poll(() => viewParams(page)).toEqual({ view: sharedViewId })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-list')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId(`tasks-list-row-${bugKey}`)).toBeVisible({ timeout: 30_000 })

  // Renaming keeps an unsaved change in place; it is still unsaved afterwards.
  await page.getByTestId('tasks-filter-priority').selectOption('low')
  await expect(page.getByTestId('task-view-reset')).toBeVisible()
  await page.getByTestId('task-view-edit').click()
  await expect(page.getByTestId('task-view-visibility-workspace')).toBeChecked()
  await page.getByTestId('task-view-name').fill(`Renamed bugs ${RUN}`)
  await page.getByTestId('task-view-visibility-private').check()
  await page.getByTestId('task-view-submit').click()
  await expect(page.getByTestId(`task-view-tab-${sharedViewId}`)).toHaveText(`Renamed bugs ${RUN}`)
  await expect.poll(() => viewParams(page)).toEqual({ view: sharedViewId, priority: 'low' })
  await expect(page.getByTestId('tasks-filter-priority')).toHaveValue('low')
  const renamed = (await (await page.request.get(`/api/tasks/views/${sharedViewId}`)).json()).data
  expect(renamed).toMatchObject({ name: `Renamed bugs ${RUN}`, visibility: 'private' })
  expect(renamed.config.filters.priority).toBe('')

  await page.getByTestId('task-view-edit').click()
  await page.getByTestId('task-view-delete').click()
  await page.getByTestId('task-view-delete-confirm').click()
  await expect(page.getByTestId(`task-view-tab-${sharedViewId}`)).toHaveCount(0)
  await expect(page.getByTestId('task-view-tab-default')).toHaveAttribute('aria-selected', 'true')
  expect((await page.request.get(`/api/tasks/views/${sharedViewId}`)).status()).toBe(404)
})

test('a link to an All projects view of another workspace opens All projects there', async ({ page }) => {
  test.slow()
  await login(page)
  // Workspace W2 (the seeded user owns it) with two Tasks projects and an All projects view.
  const org = await page.request.post('/api/orgs', {
    data: { name: `E2E Views W2 ${RUN}`, slug: `e2e-views-w2-${RUN}` },
  })
  expect(org.status(), await org.text()).toBe(201)
  const orgId = (await org.json()).data.id as string
  orgIds.push(orgId)
  try {
    const toW2 = await page.request.post('/api/organizations/active', { data: { organizationId: orgId } })
    expect(toW2.ok(), await toW2.text()).toBeTruthy()
    const first = await createProject(page.request, `E2E W2 one ${RUN}`, `e2e-views-w2a-${RUN}`)
    await createProject(page.request, `E2E W2 two ${RUN}`, `e2e-views-w2b-${RUN}`)
    const inW2 = await createTask(page.request, first, { title: `In W2 ${RUN}`, priority: 'urgent' })
    const created = await page.request.post('/api/tasks/views', {
      data: { scope: 'all', name: `W2 urgent ${RUN}`, config: { filters: { priority: 'urgent' } } },
    })
    expect(created.status(), await created.text()).toBe(201)
    const viewId = (await created.json()).data.id as string

    // Back in the seeded workspace on one project, the link moves to W2's All projects with the view open.
    const back = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(back.ok(), await back.text()).toBeTruthy()
    await page.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('tasks-all-projects')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId(`task-view-tab-${viewId}`)).toHaveAttribute('aria-selected', 'true', {
      timeout: 30_000,
    })
    await expect(page.getByTestId(`task-row-${inW2.key}`)).toBeVisible({ timeout: 30_000 })
    expect(new URL(page.url()).searchParams.get('view')).toBe(viewId)
    const active = (await (await page.request.get('/api/projects/active')).json()).data
    expect(active.organization.id).toBe(orgId)
    expect(active.scope).toBe('all')
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('an All projects view link for someone with one project drops the view and keeps the board', async ({
  browser,
}) => {
  test.slow()
  const context = await browser.newContext()
  const single = await context.newPage()
  try {
    // A new user whose only workspace has one project, so All projects is not available to them.
    singleUser = await createWorkspaceMember(single.request)
    await db.delete(member).where(eq(member.id, singleUser.memberId))
    await loginViaProgrammaticPage(single, { email: singleUser.email, password: singleUser.password })
    const org = await single.request.post('/api/orgs', {
      data: { name: `E2E Solo ${RUN}`, slug: `e2e-views-solo-${RUN}` },
    })
    expect(org.status(), await org.text()).toBe(201)
    const orgId = (await org.json()).data.id as string
    orgIds.push(orgId)
    const toSolo = await single.request.post('/api/organizations/active', { data: { organizationId: orgId } })
    expect(toSolo.ok(), await toSolo.text()).toBeTruthy()
    const only = await createProject(single.request, `E2E Solo ${RUN}`, `e2e-views-solo-p-${RUN}`)
    await single.request.post('/api/projects/active', { data: { projectId: only } })
    const created = await single.request.post('/api/tasks/views', {
      data: { scope: 'all', name: `Solo ${RUN}`, config: {} },
    })
    expect(created.status(), await created.text()).toBe(201)
    const viewId = (await created.json()).data.id as string

    await single.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
    await expect(single.getByText('This view is not available')).toBeVisible({ timeout: 60_000 })
    await expect(single.getByTestId('tasks-board')).toBeVisible({ timeout: 30_000 })
    await expect(single.getByTestId('task-view-tab-default')).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => new URL(single.url()).searchParams.get('view')).toBeNull()
  } finally {
    await context.close()
  }
})

test('a link to a My tasks view of another workspace switches to that workspace', async ({ page }) => {
  test.slow()
  await login(page)
  const org = await page.request.post('/api/orgs', {
    data: { name: `E2E Views W3 ${RUN}`, slug: `e2e-views-w3-${RUN}` },
  })
  expect(org.status(), await org.text()).toBe(201)
  const orgId = (await org.json()).data.id as string
  orgIds.push(orgId)
  try {
    const toW3 = await page.request.post('/api/organizations/active', { data: { organizationId: orgId } })
    expect(toW3.ok(), await toW3.text()).toBeTruthy()
    await createProject(page.request, `E2E W3 one ${RUN}`, `e2e-views-w3a-${RUN}`)
    const created = await page.request.post('/api/tasks/views', {
      data: { scope: 'mine', name: `W3 anyone ${RUN}`, config: { filters: { assignee: 'anyone' } } },
    })
    expect(created.status(), await created.text()).toBe(201)
    const viewId = (await created.json()).data.id as string

    // Back in the seeded workspace, the link moves to W3 with its view open instead of dropping it.
    const back = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(back.ok(), await back.text()).toBeTruthy()
    await page.goto(`/tasks/mine?view=${viewId}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`task-view-tab-${viewId}`)).toHaveAttribute('aria-selected', 'true', {
      timeout: 60_000,
    })
    await expect(page.getByTestId('my-tasks-filter-assignee')).toHaveValue('anyone')
    expect(new URL(page.url()).searchParams.get('view')).toBe(viewId)
    const active = (await (await page.request.get('/api/projects/active')).json()).data
    expect(active.organization.id).toBe(orgId)
  } finally {
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})

test('picking the default tab while another workspace view is looked up loads the default filters', async ({
  page,
}) => {
  test.slow()
  await login(page)
  const org = await page.request.post('/api/orgs', {
    data: { name: `E2E Views W4 ${RUN}`, slug: `e2e-views-w4-${RUN}` },
  })
  expect(org.status(), await org.text()).toBe(201)
  const orgId = (await org.json()).data.id as string
  orgIds.push(orgId)
  try {
    const toW4 = await page.request.post('/api/organizations/active', { data: { organizationId: orgId } })
    expect(toW4.ok(), await toW4.text()).toBeTruthy()
    await createProject(page.request, `E2E W4 one ${RUN}`, `e2e-views-w4a-${RUN}`)
    const created = await page.request.post('/api/tasks/views', {
      data: { scope: 'mine', name: `W4 anyone ${RUN}`, config: { filters: { assignee: 'anyone' } } },
    })
    expect(created.status(), await created.text()).toBe(201)
    const viewId = (await created.json()).data.id as string
    const back = await page.request.post('/api/projects/active', { data: { projectId: projectA } })
    expect(back.ok(), await back.text()).toBeTruthy()

    // The view's workspace lookup is held until the default tab has been picked.
    let release: () => void = () => {}
    let asked: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const lookup = new Promise<void>((resolve) => (asked = resolve))
    await page.route(`**/api/tasks/views/${viewId}`, async (route) => {
      asked()
      await held
      await route.continue()
    })
    const assignees: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      // List loads only (the sidebar also asks /api/tasks/mine for personal tasks, without an assignee).
      if (url.pathname === '/api/tasks/mine' && url.searchParams.has('offset')) {
        assignees.push(url.searchParams.get('assignee') || '')
      }
    })

    await page.goto(`/tasks/mine?view=${viewId}&assignee=anyone`, { waitUntil: 'domcontentloaded' })
    // The page is mounted and waiting for the lookup.
    await lookup
    await page.getByTestId('task-view-tab-default').click({ timeout: 60_000 })
    await expect.poll(() => viewParams(page)).toEqual({})
    release()

    // The first list load runs once the lookup is answered, with the filters of the URL as it is now.
    await expect.poll(() => assignees.length, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(assignees).toEqual(['me'])
    await expect(page.getByTestId('my-tasks-filter-assignee')).toHaveValue('me')
    expect(viewParams(page)).toEqual({})
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.request.post('/api/projects/active', { data: { projectId: projectA } })
  }
})
