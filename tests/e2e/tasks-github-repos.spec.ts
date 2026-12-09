import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { expect, test, type Page } from '@playwright/test'
import { and, eq, inArray } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, githubWebhookDelivery } from '../../server/database/schema/github'
import { db } from './helpers/db'
import {
  FAKE_GITHUB_WAIT_MS,
  requireFakeGithubApp,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * Stage 06B: the GitHub repositories card in Tasks settings: the repository picker, label filters, the default
 * project, disconnecting, lost access after a (signed, fake) GitHub webhook, and the read-only view for members.
 * GitHub is a local fake API (tests/e2e/helpers/github-app.ts); the installation is seeded in the database.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUGS = { main: `e2e-gh-repos-${RUN}`, second: `e2e-gh-repos2-${RUN}` }
const installationId = randomInt(1e12, 2 ** 46)
const repo = { web: installationId + 1, api: installationId + 2 }

let fakeGithub: Server | null = null
let projectId = ''
let secondProjectId = ''
// Set once the access-lost test has connected both repositories to the project.
let repositoriesConnected = false
let organizationId = ''
let member: WorkspaceMemberFixture | null = null
const deliveryIds: string[] = []

test.describe.configure({ mode: 'serial' })
// Before anything else, and for filtered runs too: the server must be this run's, with the fake App.
requireFakeGithubApp()

async function login(page: Page, credentials = { email: TEST_EMAIL, password: TEST_PASSWORD }) {
  await loginViaProgrammaticPage(page, credentials)
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createTasksProject(page: Page, name: string, slug: string) {
  const created = await page.request.post('/api/projects', { data: { name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  return (await created.json()).data.project.id as string
}

function connectionsOf(projectIdToRead: string) {
  return db.select().from(githubRepoConnection).where(eq(githubRepoConnection.projectId, projectIdToRead))
}

test.beforeAll(async () => {
  // Another GitHub spec may hold the fake API for a while (startFakeGithubApi waits for it).
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  fakeGithub = await startFakeGithubApi({
    [installationId]: [
      { id: repo.web, full_name: `acme-${RUN}/web`, private: true },
      { id: repo.api, full_name: `acme-${RUN}/api` },
    ],
  })
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    // Removing the installation removes its connections.
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUGS.main)
    if (secondProjectId) await deleteProjectViaApi(page.request, SLUGS.second)
  } finally {
    await page.close()
    if (member) await cleanupWorkspaceMember(member)
  }
})

test('an admin connects repositories from the picker, sets a label filter, moves the default and disconnects', async ({
  page,
}) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  projectId = await createTasksProject(page, `E2E GitHub Repos ${RUN}`, SLUGS.main)
  secondProjectId = await createTasksProject(page, `E2E GitHub Repos 2 ${RUN}`, SLUGS.second)
  const [row] = await db
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
  organizationId = row.organizationId
  await db.insert(githubInstallation).values({
    id: randomUUID(),
    organizationId,
    installationId,
    accountId: installationId,
    accountLogin: `acme-${RUN}`,
    accountType: 'Organization',
    repositorySelection: 'selected',
  })
  await login(page)

  await page.goto('/tasks/settings', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-github-repos')
  await expect(card.getByTestId('task-github-repos-empty')).toBeVisible({ timeout: 90_000 })

  // The picker lists the installation's repositories, read from (fake) GitHub, and searches them.
  await card.getByTestId('task-github-repos-connect').click()
  await expect(page.getByTestId(`task-github-picker-acme-${RUN}/api`)).toBeVisible()
  // Automatic import is asked first, nothing preselected.
  await page.getByTestId('task-github-picker-auto-no').check()
  await page.getByTestId('task-github-picker-search').fill('web')
  await expect(page.getByTestId(`task-github-picker-acme-${RUN}/api`)).toHaveCount(0)
  await page.getByTestId(`task-github-picker-acme-${RUN}/web`).click()
  // acme/web is private: connecting it asks to confirm that its issues become visible to the whole project.
  await expect(page.getByTestId('task-github-picker-share')).toContainText(
    'visible to everyone who can open this project'
  )
  await page.getByTestId('task-github-picker-share-confirm').click()

  const web = card.getByTestId(`task-github-repo-acme-${RUN}/web`)
  await expect(web.getByTestId('task-github-repo-default')).toBeVisible()
  expect((await connectionsOf(projectId)).map((item) => [item.repoId, item.isDefault])).toEqual([[repo.web, true]])

  await web.getByTestId('task-github-repo-label').fill('  area: web ')
  await web.getByTestId('task-github-repo-label-save').click()
  await expect.poll(async () => (await connectionsOf(projectId))[0]?.labelFilter).toBe('area: web')

  // The second project connects the same repository (not the default) and takes the default over.
  const second = await page.request.post(`/api/tasks/projects/${secondProjectId}/github/connections`, {
    data: { repoId: repo.web, autoImport: false },
  })
  expect(second.status(), await second.text()).toBe(201)
  expect((await second.json()).data.isDefault).toBe(false)
  const moved = await page.request.patch(
    `/api/tasks/projects/${secondProjectId}/github/connections/${(await second.json()).data.id}`,
    { data: { isDefault: true } }
  )
  expect(moved.ok(), await moved.text()).toBeTruthy()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(web.getByText('Another project is the default for this repository')).toBeVisible({ timeout: 90_000 })

  // Make it the default again from the card, then disconnect it: the second project keeps the repository.
  await web.getByTestId('task-github-repo-make-default').click()
  await expect(web.getByTestId('task-github-repo-default')).toBeVisible()
  await web.getByTestId('task-github-repo-disconnect').click()
  await page.getByTestId('task-github-repo-disconnect-confirm').click()
  await expect(card.getByTestId('task-github-repos-empty')).toBeVisible()
  expect((await connectionsOf(secondProjectId)).map((item) => item.isDefault)).toEqual([true])

  // A repository id the workspace's installations do not list is refused.
  const foreign = await page.request.post(`/api/tasks/projects/${projectId}/github/connections`, {
    data: { repoId: 987654321, autoImport: false },
  })
  expect(foreign.status()).toBe(404)
})

test('a repository removed from the app on GitHub shows Access lost', async ({ page }) => {
  test.skip(!projectId, 'Needs the project from the first test')
  await login(page)
  // The second project is the default for both repositories, so this project's connections are not.
  const elsewhere = await page.request.post(`/api/tasks/projects/${secondProjectId}/github/connections`, {
    data: { repoId: repo.api, autoImport: false },
  })
  expect(elsewhere.status(), await elsewhere.text()).toBe(201)
  for (const repoId of [repo.api, repo.web]) {
    const created = await page.request.post(`/api/tasks/projects/${projectId}/github/connections`, {
      data: { repoId, autoImport: false },
    })
    expect(created.status(), await created.text()).toBe(201)
    expect((await created.json()).data.isDefault).toBe(false)
  }

  const body = JSON.stringify({
    action: 'removed',
    installation: { id: installationId, repository_selection: 'selected' },
    repositories_removed: [{ id: repo.api, full_name: `acme-${RUN}/api` }],
  })
  const deliveryId = randomUUID()
  deliveryIds.push(deliveryId)
  const delivered = await page.request.post('/api/github/app/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'installation_repositories',
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': signGithubWebhook(body),
    },
    data: body,
  })
  expect(delivered.status(), await delivered.text()).toBe(200)

  await page.goto('/tasks/settings', { waitUntil: 'domcontentloaded' })
  const api = page.getByTestId(`task-github-repo-acme-${RUN}/api`)
  await expect(api.getByTestId('task-github-repo-access-lost')).toBeVisible({ timeout: 90_000 })
  const [connection] = await db
    .select()
    .from(githubRepoConnection)
    .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repo.api)))
  expect(connection.accessLostAt).not.toBeNull()

  // A connection without access cannot be made the default; the reachable one can.
  const web = page.getByTestId(`task-github-repo-acme-${RUN}/web`)
  await expect(api.getByTestId('task-github-repo-make-default')).toHaveCount(0)
  await expect(web.getByTestId('task-github-repo-make-default')).toBeEnabled()

  // One change at a time: while one is pending, the other rows' controls are disabled.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/github/connections/*', async (route) => {
    if (route.request().method() === 'PATCH') await held
    await route.continue()
  })
  await web.getByTestId('task-github-repo-make-default').click()
  await expect(api.getByTestId('task-github-repo-disconnect')).toBeDisabled()
  await expect(web.getByTestId('task-github-repo-disconnect')).toBeDisabled()
  release()
  await expect(web.getByTestId('task-github-repo-default')).toBeVisible()
  await expect(api.getByTestId('task-github-repo-disconnect')).toBeEnabled()
  await page.unroute('**/github/connections/*')
  repositoriesConnected = true
})

test('a project member sees the repositories but cannot change them', async ({ browser }) => {
  test.skip(!repositoriesConnected, 'Needs the connections from the access-lost test')
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    member = await createWorkspaceMember(page.request)
    await login(page, { email: member.email, password: member.password })
    expect((await page.request.get(`/api/tasks/projects/${projectId}/github/repositories`)).status()).toBe(403)
    const connect = await page.request.post(`/api/tasks/projects/${projectId}/github/connections`, {
      data: { repoId: repo.web, autoImport: false },
    })
    expect(connect.status()).toBe(403)

    await page.goto('/tasks/settings', { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId('task-github-repos')
    await expect(card.getByTestId(`task-github-repo-acme-${RUN}/api`)).toBeVisible({ timeout: 90_000 })
    await expect(card.getByTestId('task-github-repos-connect')).toHaveCount(0)
    await expect(card.getByTestId('task-github-repo-disconnect')).toHaveCount(0)
    await expect(card.getByTestId('task-github-repo-label')).toHaveCount(0)
  } finally {
    await context.close()
  }
})
