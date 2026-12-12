import { expect, test, type Page } from '@playwright/test'
import { loginViaProgrammatic, loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  testUserOrganizationIds,
  type TasksTestUser,
} from './helpers/tasks-user'

let owner: TasksTestUser
let projectId = ''

// This file's own user: other specs share the seeded user, whose menu these tests change.
test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'navprefs')
  const context = await browser.newContext()
  try {
    await loginViaProgrammatic(context.request, owner)
    const created = await context.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: 'Nav prefs' },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id
  } finally {
    await context.close()
  }
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({
    organizationIds: await testUserOrganizationIds(owner.userId),
    userIds: [owner.userId],
  })
})

async function tabUrls(page: Page) {
  return page
    .getByTestId('mobile-tab-bar')
    .locator('[data-tab-slot]')
    .evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.tabUrl))
}

test.describe('Menu customization', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ page }) => {
    await loginViaProgrammaticPage(page, owner)
    const active = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(active.ok(), await active.text()).toBeTruthy()
    // The full menu, and two known tabs (Overview and Feedback exist in every project).
    const reset = await page.request.put('/api/user/navigation', {
      headers: withOriginHeaders('/dashboard'),
      data: { hidden: [], mobileTabs: ['/dashboard', '/feedback'] },
    })
    expect(reset.ok(), await reset.text()).toBeTruthy()
  })

  // Only pages every project has (the seeded project has Feedback as its only tool).
  test('hides and shows a sidebar entry, and the choice persists', async ({ page }) => {
    await page.goto('/dashboard')
    const sidebar = page.getByTestId('app-sidebar')
    const submissionsLink = sidebar.locator('a[href="/submissions"]')
    await expect(submissionsLink).toBeVisible()

    await page.getByTestId('nav-user-trigger').click()
    await page.getByTestId('nav-user-customize-menu').click()
    await expect(page.getByTestId('sidebar-edit-banner')).toBeVisible()
    // Settings is locked: it has no eye button.
    await expect(sidebar.getByRole('button', { name: 'Hide Settings', exact: true })).toHaveCount(0)

    const saved = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/user/navigation' && r.request().method() === 'PUT'
    )
    await sidebar.getByRole('button', { name: 'Hide My submissions', exact: true }).click()
    await saved
    await page.getByTestId('sidebar-edit-done').click()
    await expect(submissionsLink).toHaveCount(0)

    await page.reload()
    await expect(sidebar.locator('a[href="/dashboard"]').first()).toBeVisible()
    await expect(submissionsLink).toHaveCount(0)

    await page.getByTestId('nav-user-trigger').click()
    await page.getByTestId('nav-user-customize-menu').click()
    await sidebar.getByRole('button', { name: 'Show My submissions', exact: true }).click()
    await page.getByTestId('sidebar-edit-done').click()
    await expect(submissionsLink).toBeVisible()
  })

  test.describe('phone tab bar', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('hold to edit: add, remove and reorder tabs; the order persists', async ({ page }) => {
      await page.goto('/dashboard')
      await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
      await expect.poll(() => tabUrls(page)).toEqual(['/dashboard', '/feedback'])

      // Hold a tab: edit mode, without opening it.
      const box = await page.getByTestId('mobile-tab-feedback').boundingBox()
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
      await page.mouse.down()
      await page.waitForTimeout(700)
      await page.mouse.up()
      await expect(page.getByTestId('mobile-tab-done')).toBeVisible()
      await expect(page).toHaveURL(/\/dashboard$/)

      // Add: the new tab goes where the Add tile was (last). The tabs wiggle, so clicks are forced.
      await page.getByTestId('mobile-tab-add').click({ force: true })
      await page.getByTestId('tab-picker-page-/submissions').click()
      await expect.poll(() => tabUrls(page)).toEqual(['/dashboard', '/feedback', '/submissions'])
      // A tap on the closing sheet's backdrop counts as outside the bar and would end editing.
      await expect(page.getByTestId('mobile-tab-picker')).toHaveCount(0)

      await page.getByTestId('mobile-tab-remove-dashboard').click({ force: true })
      await expect.poll(() => tabUrls(page)).toEqual(['/feedback', '/submissions'])

      // Drag My submissions to the first slot.
      const from = await page.getByTestId('mobile-tab-submissions').boundingBox()
      const to = await page.getByTestId('mobile-tab-feedback').boundingBox()
      const y = from!.y + from!.height / 2
      await page.mouse.move(from!.x + from!.width / 2, y)
      await page.mouse.down()
      await page.mouse.move(to!.x + to!.width / 2, y, { steps: 12 })
      await page.mouse.up()
      await expect.poll(() => tabUrls(page)).toEqual(['/submissions', '/feedback'])

      await page.getByTestId('mobile-tab-done').click()
      await expect(page.getByTestId('mobile-tab-done')).toHaveCount(0)
      await expect(page.getByTestId('mobile-tab-add')).toHaveCount(0)

      // Saved on the server (not only shown), then still there after a reload.
      await expect
        .poll(async () => (await (await page.request.get('/api/user/navigation')).json()).data.mobileTabs)
        .toEqual(['/submissions', '/feedback'])
      await page.reload()
      await expect.poll(() => tabUrls(page)).toEqual(['/submissions', '/feedback'])
    })
  })
})
