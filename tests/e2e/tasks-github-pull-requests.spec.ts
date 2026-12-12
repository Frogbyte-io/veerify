import { randomInt, randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { db } from './helpers/db'
import { requireFakeGithubApp, signGithubWebhook } from './helpers/github-app'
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
 * #230 Stage C: pull requests connected to tasks from signed `pull_request` deliveries. A PR naming the task key in
 * its title or branch, or closing the task's linked issue, shows on the task (API and the pane's PR button); a later
 * edit that drops the reference removes it, a merge shows as merged, and an older delivery changes nothing. The
 * installation and the repository connection are seeded in the database (no GitHub calls are made for PRs).
 */
const RUN = Date.now()
const SLUG = `e2e-gh-prs-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/web`, visibility: 'public' }

let owner: TasksTestUser
let projectId = ''
const deliveryIds: string[] = []

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })
test.use({ viewport: { width: 1600, height: 900 } })
// The server must be this run's, with the fake App config (the webhook needs its secret).
requireFakeGithubApp()

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'prs')
})

test.afterAll(async () => {
  await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
  if (deliveryIds.length) {
    await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
  }
  if (owner) {
    await cleanupTasksTestUsers({
      organizationIds: await testUserOrganizationIds(owner.userId),
      userIds: [owner.userId],
    })
  }
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E PRs ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
    const [row] = await db
      .select({ organizationId: project.organizationId })
      .from(project)
      .where(eq(project.id, projectId))
    const installationRowId = randomUUID()
    await db.insert(githubInstallation).values({
      id: installationRowId,
      organizationId: row.organizationId,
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
      repoVisibility: 'public',
      isDefault: true,
    })
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, title: string) {
  const response = await request.post(`/api/tasks/projects/${projectId}`, { data: { title } })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function pullRequestsOf(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/tasks/projects/${projectId}/${id}`)
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.pullRequests as { number: number; state: string; url: string }[]
}

let clock = Date.now()
function pullRequest(number: number, overrides: Record<string, unknown> = {}) {
  clock += 1000
  return {
    id: installationId + 500 + number,
    node_id: `PR_e2e_${RUN}_${number}`,
    number,
    title: `Change ${number}`,
    body: '',
    state: 'open',
    draft: false,
    merged: false,
    head: { ref: `change-${number}` },
    html_url: `https://github.com/${repo.full_name}/pull/${number}`,
    updated_at: new Date(clock).toISOString(),
    ...overrides,
  }
}

async function deliver(request: APIRequestContext, action: string, pr: Record<string, unknown>, repository = repo) {
  const body = JSON.stringify({ installation: { id: installationId }, action, pull_request: pr, repository })
  const deliveryId = randomUUID()
  deliveryIds.push(deliveryId)
  const response = await request.post('/api/github/app/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signGithubWebhook(body),
    },
    data: body,
  })
  expect(response.status(), await response.text()).toBe(200)
}

test('a PR naming the task key or closing its issue shows on the task, follows edits and merges', async ({ page }) => {
  await login(page)
  const byKey = await createTask(page.request, `By key ${RUN}`)
  const byIssue = await createTask(page.request, `By issue ${RUN}`)
  // `byIssue` is linked to issue #77 of the repository.
  await db.insert(taskGithubIssue).values({
    id: randomUUID(),
    taskId: byIssue.id,
    repoId: repo.id,
    repoFullName: repo.full_name,
    issueNumber: 77,
    issueId: installationId + 77,
    issueNodeId: `I_e2e_${RUN}_77`,
    state: 'linked',
  })

  // The key in the branch name.
  const opened = pullRequest(5, { head: { ref: `feature/${byKey.key.toLowerCase()}-pane` } })
  await deliver(page.request, 'opened', opened)
  await expect.poll(async () => (await pullRequestsOf(page.request, byKey.id)).map((pr) => pr.number)).toEqual([5])
  expect(await pullRequestsOf(page.request, byIssue.id)).toEqual([])

  // The pane shows it as a button that opens the PR.
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${byKey.key}&taskProject=${projectId}`, {
    waitUntil: 'domcontentloaded',
  })
  const pane = page.getByTestId('tasks-pane')
  const button = pane.getByTestId('task-pull-request')
  await expect(button).toBeVisible({ timeout: PAGE_LOAD })
  await expect(button).toHaveAttribute('href', new RegExp(`/${repo.full_name}/pull/5$`))
  await expect(button).toContainText('PR #5')

  // An older delivery (a late `opened`) changes nothing; an edit that moves to "Fixes #77" moves the PR.
  await deliver(page.request, 'edited', { ...opened, head: { ref: 'other' }, updated_at: new Date(0).toISOString() })
  expect((await pullRequestsOf(page.request, byKey.id)).map((pr) => pr.number)).toEqual([5])
  await deliver(page.request, 'edited', pullRequest(5, { head: { ref: 'other' }, body: 'Fixes #77' }))
  expect(await pullRequestsOf(page.request, byKey.id)).toEqual([])
  expect((await pullRequestsOf(page.request, byIssue.id)).map((pr) => pr.number)).toEqual([5])
  // The open pane follows without a reload.
  await expect(button).toHaveCount(0, { timeout: PAGE_LOAD })

  // Merged.
  await deliver(page.request, 'closed', pullRequest(5, { body: 'Fixes #77', state: 'closed', merged: true }))
  expect((await pullRequestsOf(page.request, byIssue.id))[0]).toMatchObject({ number: 5, state: 'merged' })

  // A delivery saying the repository is private now marks the connection so; unshared, its PRs stop showing.
  await deliver(page.request, 'edited', pullRequest(5, { body: 'Fixes #77', state: 'closed', merged: true }), {
    ...repo,
    visibility: 'private',
  })
  const [connection] = await db
    .select({ repoVisibility: githubRepoConnection.repoVisibility })
    .from(githubRepoConnection)
    .where(eq(githubRepoConnection.projectId, projectId))
  expect(connection.repoVisibility).toBe('private')
  expect(await pullRequestsOf(page.request, byIssue.id)).toEqual([])
})
