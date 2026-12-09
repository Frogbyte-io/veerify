import { expect, test, type Page } from '@playwright/test'
import { loginViaProgrammaticPage, withOriginHeaders } from './helpers/auth'
import { startFakeLlm, type FakeLlm } from './helpers/fake-llm'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
} from './helpers/tasks-user'

/**
 * Stage 11D: New task is description-first, and the title is suggested by the workspace's own AI key (a local fake
 * Anthropic API, `helpers/fake-llm.ts`), falling back to the first sentence when the AI is slow.
 */
const RUN = Date.now()
const SLUG = `e2e-title-${RUN}`
const DESCRIPTION = `Chairs for room ${RUN} came late twice. Call the supplier and ask for a discount.`

let owner: TasksTestUser
let fake: FakeLlm
let projectId = ''
let keyReady = false

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  fake = await startFakeLlm()
  owner = await createTasksTestUser(browser, 'title')
})

test.afterAll(async () => {
  await fake?.close()
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E Title ${RUN}`, slug: SLUG } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
  if (!keyReady) {
    // The server checks the key against the provider: only a server pointed at the fake accepts it.
    const saved = await page.request.put('/api/workspace/api-keys/anthropic', {
      headers: withOriginHeaders('/workspace'),
      data: { apiKey: 'sk-ant-api03-e2e-fake-key-000000' },
    })
    expect(saved.ok(), await saved.text()).toBeTruthy()
    const status = (await saved.json()).data?.status
    test.skip(status !== 'valid', 'The server under test does not use the fake LLM (ANTHROPIC_API_BASE_URL)')
    keyReady = true
  }
}

async function openNewTask(page: Page, phone = false) {
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  const button = page.getByTestId(phone ? 'tasks-new-fab' : 'tasks-new')
  await expect(button).toBeVisible({ timeout: PAGE_LOAD })
  if (phone) await button.tap()
  else await button.click()
  const description = page.getByTestId('task-create-description')
  await expect(description).toBeFocused()
  return description
}

test('the AI suggests the title from the description; Create uses it', async ({ page }) => {
  await login(page)
  fake.answer = { title: `Ask supplier ${RUN} for a discount`, delayMs: 0 }
  const description = await openNewTask(page)
  await description.fill(DESCRIPTION)
  await expect(page.getByTestId('task-create-title')).toHaveAttribute(
    'placeholder',
    `Ask supplier ${RUN} for a discount`,
    { timeout: PAGE_LOAD }
  )
  await expect(page.getByTestId('task-create-title-hint')).toContainText('suggested by AI')
  expect(fake.requests.some((r) => r.path === '/v1/messages' && JSON.stringify(r.body).includes(`room ${RUN}`))).toBe(
    true
  )
  const created = page.waitForResponse(
    (r) => r.url().endsWith(`/api/tasks/projects/${projectId}`) && r.request().method() === 'POST'
  )
  await page.getByTestId('task-create-submit').click()
  const task = (await (await created).json()).data as { title: string; description: string }
  expect(task.title).toBe(`Ask supplier ${RUN} for a discount`)
  expect(task.description).toBe(DESCRIPTION)
})

test('a slow AI falls back to the first sentence', async ({ page }) => {
  await login(page)
  fake.answer = { title: 'Too late', delayMs: 4_500 }
  const description = await openNewTask(page)
  await description.fill(`Slow ${DESCRIPTION}`)
  await expect(page.getByTestId('task-create-title-hint')).toContainText('first sentence', { timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-create-title')).toHaveAttribute(
    'placeholder',
    `Slow Chairs for room ${RUN} came late twice`
  )
  await expect(page.getByTestId('task-create-title-hint')).not.toContainText('Suggesting', { timeout: 10_000 })
  await expect(page.getByTestId('task-create-title')).toHaveAttribute(
    'placeholder',
    `Slow Chairs for room ${RUN} came late twice`
  )
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('New task opens on the description and suggests a title', async ({ page }) => {
    await login(page)
    fake.answer = { title: `Phone title ${RUN}`, delayMs: 0 }
    const description = await openNewTask(page, true)
    await description.fill(`Phone ${DESCRIPTION}`)
    await expect(page.getByTestId('task-create-title')).toHaveAttribute('placeholder', `Phone title ${RUN}`, {
      timeout: PAGE_LOAD,
    })
  })
})
