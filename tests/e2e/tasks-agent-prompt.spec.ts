import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { organization } from '../../server/database/schema/auth'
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
 * Stage 12C: the Agent section of a task. Without a webhook it shows the prompt, Copy and Edit and says why Start is
 * not offered; ⋯ → Copy agent prompt copies the same text; with a webhook, Start sends the (edited) prompt.
 */
const RUN = Date.now()
const SLUG = `e2e-agent-${RUN}`

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'agent')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E Agent ${RUN}`, slug: SLUG } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(page: Page, title: string) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}`, {
    data: { title, description: 'Update the parts list.' },
  })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function openTask(page: Page, key: string) {
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${key}&taskProject=${projectId}`, {
    waitUntil: 'domcontentloaded',
  })
  await expect(page.getByTestId('task-agent-preview')).toContainText(`Work on Veerify task ${key}`, {
    timeout: PAGE_LOAD,
  })
}

for (const size of [
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
]) {
  test.describe(size.name, () => {
    test.use({ viewport: size.viewport })

    test('without a webhook: prompt, Copy, Edit and why Start is not offered', async ({ page, context, baseURL }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
      await login(page)
      const task = await createTask(page, `Board revision ${size.name} ${RUN}`)
      await openTask(page, task.key)

      const section = page.getByTestId('task-agent')
      await expect(section.getByTestId('task-agent-status')).toHaveText('No agent connected')
      await expect(section.getByTestId('task-agent-reason')).toContainText('No agent connected')
      await expect(section.getByTestId('task-agent-setup')).toHaveAttribute('href', '/workspace?tab=integrations')
      await expect(section.getByTestId('task-agent-start')).toHaveCount(0)

      await section.getByTestId('task-agent-copy').click()
      await expect(page.getByText('Prompt copied')).toBeVisible()
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      expect(copied).toContain(`Work on Veerify task ${task.key}`)
      expect(copied).toContain('Update the parts list.')

      // The ⋯ menu copies the same text.
      await page.evaluate(() => navigator.clipboard.writeText(''))
      await page.getByTestId('task-detail-menu').click()
      await page.getByTestId('task-detail-copy-agent-prompt').click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(copied)

      // Edit: the whole prompt, editable for this copy only.
      await section.getByTestId('task-agent-edit').click()
      const text = page.getByTestId('task-agent-text')
      await expect(text).toHaveValue(copied)
      await text.fill('Only the summary, please.')
      await page.getByTestId('task-agent-dialog-copy').click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Only the summary, please.')
      await expect(page.getByTestId('task-agent-dialog-start')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('task-agent-dialog')).toHaveCount(0)
      // The preview still shows the built prompt.
      await expect(section.getByTestId('task-agent-preview')).toContainText(`Work on Veerify task ${task.key}`)

      // With the Agent section switched off (a docked pane, wide screens), ⋯ → Copy agent prompt reads the prompt on
      // the click and still copies it.
      await page.setViewportSize({ width: 1800, height: 900 })
      await page.evaluate(() =>
        window.localStorage.setItem('veerify.tasks.pane', JSON.stringify({ hidden: false, off: ['agent'] }))
      )
      await page.reload()
      await expect(page.getByTestId('task-detail-title')).toContainText('Board revision', {
        timeout: PAGE_LOAD,
      })
      await expect(page.getByTestId('task-agent')).toHaveCount(0)
      await page.evaluate(() => navigator.clipboard.writeText(''))
      await page.getByTestId('task-detail-menu').click()
      await page.getByTestId('task-detail-copy-agent-prompt').click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(copied)
      await page.evaluate(() => window.localStorage.removeItem('veerify.tasks.pane'))
      await page.setViewportSize(size.viewport)
    })
  })
}

test.describe('with a webhook', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('Start sends the edited prompt', async ({ page }) => {
    await login(page)
    const [org] = await db
      .select({ slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, owner.organizationId))
    const hook = await page.request.put(`/api/orgs/${org!.slug}/agent-webhook`, {
      data: { name: 'E2E Agent', url: 'https://agent.example.com/hook' },
    })
    expect(hook.ok(), await hook.text()).toBeTruthy()
    const task = await createTask(page, `Start ${RUN}`)

    // The delivery itself is covered by the integration suite; here the route answers as the server would.
    let sentBody: Record<string, unknown> | null = null
    await page.route('**/agent-handoff', async (route) => {
      sentBody = route.request().postDataJSON()
      await route.fulfill({
        json: { success: true, data: { handedOff: true, task: task.key, agent: 'E2E Agent', deliveryId: 'd1' } },
      })
    })
    await openTask(page, task.key)
    const section = page.getByTestId('task-agent')
    await expect(section.getByTestId('task-agent-status')).toHaveText('E2E Agent connected')
    await expect(section.getByTestId('task-agent-reason')).toHaveCount(0)
    await expect(section.getByTestId('task-agent-start')).toHaveText(/Start in E2E Agent/)

    await section.getByTestId('task-agent-edit').click()
    await page.getByTestId('task-agent-text').fill('Edited prompt')
    await page.getByTestId('task-agent-dialog-start').click()
    await expect(page.getByText(`Sent ${task.key} to E2E Agent`)).toBeVisible()
    expect(sentBody).toEqual({ prompt: 'Edited prompt' })
    await expect(page.getByTestId('task-agent-dialog')).toHaveCount(0)
  })
})
