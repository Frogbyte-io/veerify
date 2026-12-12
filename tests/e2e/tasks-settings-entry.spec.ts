import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { member } from '../../server/database/schema/auth'
import { projectMember } from '../../server/database/schema/feedback'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
} from './helpers/tasks-user'

/**
 * The Tasks page's settings entry (#191): project admins get a gear that opens Tasks settings (and, with several
 * projects, a menu with each project's settings and GitHub repositories); plain members do not see it.
 */
const RUN = Date.now()

let owner: TasksTestUser
let teammate: TasksTestUser
const projects: Record<string, string> = {}

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'settingsowner')
  teammate = await createTasksTestUser(browser, 'settingsmember')
  await db
    .insert(member)
    .values({ id: randomUUID(), organizationId: owner.organizationId, userId: teammate.userId, role: 'member' })
})

test.afterAll(async () => {
  const ids = [owner, teammate].filter(Boolean)
  const orgs = (await Promise.all(ids.map((who) => testUserOrganizationIds(who.userId)))).flat()
  await cleanupTasksTestUsers({ organizationIds: [...new Set(orgs)], userIds: ids.map((who) => who.userId) })
})

async function project(page: Page, name: string) {
  if (projects[name]) return projects[name]
  const slug = `e2e-set-${name}-${RUN}`
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `${name} ${RUN}`, slug },
  })
  expect(created.status(), await created.text()).toBe(201)
  const id = (await created.json()).data.project.id as string
  const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  projects[name] = id
  return id
}

async function openAs(page: Page, who: TasksTestUser) {
  await loginViaProgrammaticPage(page, who)
  const active = await page.request.post('/api/organizations/active', {
    data: { organizationId: owner.organizationId },
  })
  expect(active.ok(), await active.text()).toBeTruthy()
}

test('an admin with one project filtered gets a gear straight to its settings', async ({ page }) => {
  await openAs(page, owner)
  const alpha = await project(page, 'alpha')
  await project(page, 'beta')
  await page.goto(`/tasks?view=all&project=${alpha}`, { waitUntil: 'domcontentloaded' })
  const link = page.getByTestId('tasks-settings-link')
  await expect(link).toBeVisible({ timeout: PAGE_LOAD })
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/tasks/settings\\?project=${alpha}`))
  await expect(page.getByTestId('tasks-settings-page')).toBeVisible()
})

test('with several projects the menu offers each project and its GitHub repositories', async ({ page }) => {
  await openAs(page, owner)
  await page.goto('/tasks?view=all', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('tasks-settings-menu').click({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`tasks-settings-project-${projects.alpha}`)).toBeVisible()
  await page.getByTestId(`tasks-settings-github-${projects.beta}`).click()
  await expect(page).toHaveURL(new RegExp(`project=${projects.beta}.*tab=github|tab=github.*project=${projects.beta}`))
})

test('a plain member sees no settings entry', async ({ page }) => {
  await openAs(page, teammate)
  await page.goto(`/tasks?view=all&project=${projects.alpha}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-header')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-layout-list')).toBeVisible()
  await expect(page.getByTestId('tasks-settings-link')).toHaveCount(0)
  await expect(page.getByTestId('tasks-settings-menu')).toHaveCount(0)
})

test('an admin of one project gets no gear while another project (or Personal) is filtered', async ({ page }) => {
  await db
    .insert(projectMember)
    .values({ id: randomUUID(), projectId: projects.alpha, userId: teammate.userId, role: 'admin' })
  await openAs(page, teammate)
  await page.goto(`/tasks?view=all&project=${projects.beta}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-layout-list')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-settings-link')).toHaveCount(0)
  await expect(page.getByTestId('tasks-settings-menu')).toHaveCount(0)
  await page.goto('/tasks?view=all&project=personal', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-layout-list')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-settings-menu')).toHaveCount(0)
  await page.goto(`/tasks?view=all&project=${projects.alpha}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-settings-link')).toBeVisible({ timeout: PAGE_LOAD })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the gear fits the header and opens the settings', async ({ page }) => {
    await openAs(page, owner)
    await page.goto(`/tasks?view=all&project=${projects.alpha}`, { waitUntil: 'domcontentloaded' })
    const link = page.getByTestId('tasks-settings-link')
    await expect(link).toBeVisible({ timeout: PAGE_LOAD })
    const box = await link.boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
    await link.tap()
    await expect(page).toHaveURL(/\/tasks\/settings/)
  })
})
