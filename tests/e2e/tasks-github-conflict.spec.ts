import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { openProjectTasks } from './helpers/tasks-user'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task } from '../../server/database/schema/tasks'
import { db } from './helpers/db'
import {
  createFakeIssueStore,
  FAKE_GITHUB_WAIT_MS,
  requireFakeGithubApp,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Stage 07B: Veerify → GitHub. "Create GitHub issue" on the task page and in quick-create, the conflict badge and
 * resolve dialog, and the delete dialog closing the issue. GitHub is the local fake API with an issue store
 * (tests/e2e/helpers/github-app.ts); the server's sync worker writes to it.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG = `e2e-gh-push-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/push` }
const repoKey = repo.full_name.toLowerCase()
const store = createFakeIssueStore()

let fakeGithub: Server | null = null
let projectId = ''
const deliveryIds: string[] = []

test.describe.configure({ mode: 'serial' })
requireFakeGithubApp()

async function login(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function deliver(request: APIRequestContext, event: string, payload: Record<string, unknown>) {
  const body = JSON.stringify({ installation: { id: installationId }, ...payload })
  const deliveryId = randomUUID()
  deliveryIds.push(deliveryId)
  const response = await request.post('/api/github/app/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signGithubWebhook(body),
    },
    data: body,
  })
  expect(response.status(), await response.text()).toBe(200)
}

function fakeIssue(title: string) {
  return [...(store.issues.get(repoKey)?.values() ?? [])].find((issue) => issue.title === title) ?? null
}

async function linkOf(taskId: string) {
  const [row] = await db.select().from(taskGithubIssue).where(eq(taskGithubIssue.taskId, taskId))
  return row ?? null
}

async function createTaskViaApi(page: Page, title: string) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}`, {
    data: { title, type: 'bug', priority: 'high' },
  })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

test.beforeAll(async () => {
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  fakeGithub = await startFakeGithubApi({ [installationId]: [repo] }, store)
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
  }
})

test('a task creates its GitHub issue from the task page and from quick-create', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E GitHub Push ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const [row] = await db
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
  const installationRowId = randomUUID()
  await db.insert(githubInstallation).values({
    id: installationRowId,
    organizationId: row!.organizationId,
    installationId,
    accountId: installationId,
    accountLogin: `acme-${RUN}`,
    accountType: 'Organization',
    repositorySelection: 'selected',
  })
  await db.insert(githubRepoConnection).values({
    id: randomUUID(),
    projectId,
    installationRowId,
    repoId: repo.id,
    repoFullName: repo.full_name,
    isDefault: true,
    autoImport: true,
    repoVisibility: 'public',
  })
  await login(page)

  const first = await createTaskViaApi(page, 'Ship the importer')
  await page.goto(`/tasks/${first.key}`, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('task-github-create-open').click({ timeout: 90_000 })
  await expect(page.getByTestId('task-github-create-repo')).toHaveValue(/.+/)
  await page.getByTestId('task-github-create-confirm').click()
  // The worker creates it right after the request (best effort kick; the minute job otherwise).
  await expect.poll(() => fakeIssue('Ship the importer'), { timeout: 90_000 }).not.toBeNull()
  const issue = fakeIssue('Ship the importer')!
  expect(issue.labels.map((label) => label.name).sort()).toEqual(['priority:high', 'type:bug'])
  await expect.poll(async () => (await linkOf(first.id))?.state, { timeout: 30_000 }).toBe('linked')
  // The open page follows without a reload (the worker announces the task change).
  await expect(page.getByTestId('task-github-issue-link')).toHaveText(`${repo.full_name}#${issue.number}`, {
    timeout: 90_000,
  })

  // Quick-create: "Create GitHub issue" is on by default.
  await openProjectTasks(page, projectId)
  await page.getByTestId('tasks-new').click({ timeout: 90_000 })
  await page.getByTestId('task-create-title').fill('Quick one with an issue')
  await expect(page.getByTestId('task-create-github-issue')).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('task-create-submit').click()
  await expect.poll(() => fakeIssue('Quick one with an issue'), { timeout: 90_000 }).not.toBeNull()
})

test('a conflict shows on the card and the dialog resolves it on both sides', async ({ page }) => {
  test.slow()
  await login(page)
  const [linked] = await db
    .select({ task, link: taskGithubIssue })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(eq(task.title, 'Ship the importer'))
  expect(linked).toBeDefined()
  const issue = fakeIssue('Ship the importer')!
  // Changed here (without a push yet) and on GitHub, differently.
  await db
    .update(task)
    .set({ title: 'Ship the importer (Veerify)', priority: 'low' })
    .where(eq(task.id, linked!.task.id))
  issue.title = 'Ship the importer (GitHub)'
  issue.labels = [{ name: 'type:bug' }, { name: 'priority:urgent' }]
  issue.updated_at = new Date(Date.now() + 5_000).toISOString()
  await deliver(page.request, 'issues', {
    action: 'edited',
    issue,
    repository: { ...repo, visibility: 'public' },
    sender: { id: 1, login: 'someone' },
  })
  const read = await page.request.get(`/api/tasks/projects/${projectId}/${linked!.task.id}`)
  const key = (await read.json()).data.key as string
  await openProjectTasks(page, projectId)
  const card = page.getByTestId(`task-card-${key}`)
  await expect(card.getByTestId('task-github-badge-conflict')).toBeVisible({ timeout: 90_000 })

  await page.goto(`/tasks/${key}`, { waitUntil: 'domcontentloaded' })
  const resolve = page.getByTestId('task-github-resolve')
  await expect(resolve).toBeVisible({ timeout: 90_000 })
  const dialog = page.getByTestId('task-conflict-dialog')
  // The side column's sections still load and can move the button from under the mouse: click again if it missed.
  await expect(async () => {
    if (!(await dialog.isVisible())) await resolve.click({ timeout: 2_000 })
    await expect(dialog).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  await expect(dialog.getByTestId('task-conflict-field-title')).toContainText('Ship the importer (GitHub)')
  await dialog.getByTestId('task-conflict-title-github').check()
  await dialog.getByTestId('task-conflict-priority-veerify').check()
  await dialog.getByTestId('task-conflict-save').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('task-title')).toHaveValue('Ship the importer (GitHub)')
  await expect(page.getByTestId('task-github-resolve')).toHaveCount(0)
  // GitHub gets Veerify's priority; the title was GitHub's already.
  await expect
    .poll(() => issue.labels.map((label) => label.name).sort(), { timeout: 90_000 })
    .toEqual(['priority:low', 'type:bug'])
  expect(issue.title).toBe('Ship the importer (GitHub)')

  // Deleting the task says it closes the issue, and does.
  await page.getByTestId('task-delete').click()
  await expect(page.getByTestId('task-delete-github')).toContainText(`${repo.full_name}#${issue.number}`)
  await page.getByTestId('task-delete-confirm').click()
  await expect.poll(() => issue.state, { timeout: 90_000 }).toBe('closed')
  expect(issue.state_reason).toBe('not_planned')
})
