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
  editRepoSettings,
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
const SLUGS = { main: `e2e-gh-repos-${RUN}`, second: `e2e-gh-repos2-${RUN}`, batch: `e2e-gh-repos3-${RUN}` }
const installationId = randomInt(1e12, 2 ** 46)
const repo = {
  web: installationId + 1,
  api: installationId + 2,
}
// The multi-select test has its own installation, so it also runs on its own.
const batchInstallationId = installationId + 100
const batchOwner = `batch-${RUN}`
const batchRepo = {
  web: batchInstallationId + 1,
  corp: batchInstallationId + 2,
  api: batchInstallationId + 3,
  docs: batchInstallationId + 4,
  sdk: batchInstallationId + 5,
  cli: batchInstallationId + 6,
  app: batchInstallationId + 7,
  lib: batchInstallationId + 8,
  ops: batchInstallationId + 9,
  zen: batchInstallationId + 10,
}

let fakeGithub: Server | null = null
let projectId = ''
let secondProjectId = ''
let batchProjectId = ''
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
  const created = await page.request.post('/api/projects', { data: { tools: ['feedbackEnabled'], name, slug } })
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
    [batchInstallationId]: [
      { id: batchRepo.web, full_name: `${batchOwner}/web`, private: true },
      { id: batchRepo.corp, full_name: `${batchOwner}/corp`, visibility: 'internal' },
      { id: batchRepo.api, full_name: `${batchOwner}/api` },
      { id: batchRepo.docs, full_name: `${batchOwner}/docs` },
      { id: batchRepo.sdk, full_name: `${batchOwner}/sdk` },
      { id: batchRepo.cli, full_name: `${batchOwner}/cli` },
      { id: batchRepo.app, full_name: `${batchOwner}/app` },
      { id: batchRepo.lib, full_name: `${batchOwner}/lib` },
      { id: batchRepo.ops, full_name: `${batchOwner}/ops` },
      { id: batchRepo.zen, full_name: `${batchOwner}/zen` },
    ],
  })
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    // Removing the installation removes its connections.
    await db
      .delete(githubInstallation)
      .where(inArray(githubInstallation.installationId, [installationId, batchInstallationId]))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUGS.main)
    if (secondProjectId) await deleteProjectViaApi(page.request, SLUGS.second)
    if (batchProjectId) await deleteProjectViaApi(page.request, SLUGS.batch)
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

  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-github-repos')
  await expect(card.getByTestId('task-github-repos-empty')).toBeVisible({ timeout: 90_000 })

  // The picker lists the installation's repositories, read from (fake) GitHub, and searches them.
  await card.getByTestId('task-github-repos-connect').click()
  await expect(page.getByTestId(`task-github-picker-acme-${RUN}/api`)).toBeVisible()
  await page.getByTestId('task-github-picker-search').fill('web')
  await expect(page.getByTestId(`task-github-picker-acme-${RUN}/api`)).toHaveCount(0)
  await page.getByTestId(`task-github-picker-acme-${RUN}/web`).check()
  await page.getByTestId('task-github-picker-connect').click()
  // acme/web is private: connecting it asks to confirm that its issues become visible to the whole project.
  await expect(page.getByTestId('task-github-picker-share')).toContainText(
    'visible to everyone who can open this project'
  )
  await page.getByTestId('task-github-picker-share-confirm').click()

  const web = card.getByTestId(`task-github-repo-acme-${RUN}/web`)
  await expect(web.getByTestId('task-github-repo-default')).toBeVisible()
  expect((await connectionsOf(projectId)).map((item) => [item.repoId, item.isDefault])).toEqual([[repo.web, true]])

  await editRepoSettings(page, web, (dialog) =>
    dialog.getByTestId('task-github-repo-settings-label').fill('  area: web ')
  )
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

  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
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

    await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId('task-github-repos')
    await expect(card.getByTestId(`task-github-repo-acme-${RUN}/api`)).toBeVisible({ timeout: 90_000 })
    await expect(card.getByTestId('task-github-repos-connect')).toHaveCount(0)
    await expect(card.getByTestId('task-github-repo-disconnect')).toHaveCount(0)
    await card.getByTestId(`task-github-repo-acme-${RUN}/api`).getByTestId('task-github-repo-settings-open').click()
    const settings = page.getByTestId('task-github-repo-settings')
    await expect(settings.getByTestId('task-github-repo-settings-label')).toHaveAttribute('readonly', '')
    await expect(settings.getByTestId('task-github-repo-settings-save')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

type ConnectBody = { repoId: number; autoImport: boolean; confirmPrivate?: boolean }

function recordConnectBodies(page: Page) {
  const bodies: ConnectBody[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/github/connections')) {
      bodies.push(request.postDataJSON())
    }
  })
  return bodies
}

async function openBatchPicker(page: Page) {
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-github-repos')
  await expect(card.getByTestId('task-github-repos-connect')).toBeEnabled({ timeout: 90_000 })
  await card.getByTestId('task-github-repos-connect').click()
  await expect(page.getByTestId(`task-github-picker-row-${batchOwner}/web`)).toBeVisible()
  return card
}

test('an admin connects several repositories at once, with one sharing confirmation, and retries a failure', async ({
  page,
}) => {
  test.slow()
  // The admin is on a phone.
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  batchProjectId = await createTasksProject(page, `E2E GitHub Repos 3 ${RUN}`, SLUGS.batch)
  const [row] = await db
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, batchProjectId))
  await db.insert(githubInstallation).values({
    id: randomUUID(),
    organizationId: row.organizationId,
    installationId: batchInstallationId,
    accountId: batchInstallationId,
    accountLogin: batchOwner,
    accountType: 'Organization',
    repositorySelection: 'selected',
  })
  const active = await page.request.post('/api/projects/active', { data: { projectId: batchProjectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
  const bodies = recordConnectBodies(page)

  const card = await openBatchPicker(page)
  const picker = (name: string) => page.getByTestId(`task-github-picker-${batchOwner}/${name}`)
  const connect = page.getByTestId('task-github-picker-connect')
  await expect(connect).toBeDisabled()
  await expect(connect).toHaveText('Connect 0 repositories')

  // Three repositories, one private and one internal; the checkboxes are labelled by the repository name and work by
  // keyboard.
  await page.getByRole('checkbox', { name: `${batchOwner}/web` }).check()
  await picker('corp').check()
  await picker('api').focus()
  await page.keyboard.press('Space')
  await expect(picker('api')).toBeChecked()
  await expect(page.getByTestId('task-github-picker-count')).toHaveText('3 selected')
  await expect(connect).toHaveText('Connect 3 repositories')
  // No automatic-import question: a selection is enough.
  await expect(page.getByTestId('task-github-picker-auto-no')).toHaveCount(0)
  await expect(connect).toBeEnabled()
  await page.screenshot({ path: test.info().outputPath('connect-repositories-phone.png') })

  // The confirmation fits a small phone too.
  await page.setViewportSize({ width: 320, height: 568 })
  await connect.click()
  // One confirmation, listing the private and the internal repository, not the public one.
  const share = page.getByTestId('task-github-picker-share')
  // The dialog scrolls on a short screen; the confirmation is reachable.
  await page.getByTestId('task-github-picker-share-confirm').scrollIntoViewIfNeeded()
  await expect(page.getByTestId('task-github-picker-share-confirm')).toBeInViewport()
  await expect(share).toContainText(`${batchOwner}/web (private)`)
  await expect(share).toContainText(`${batchOwner}/corp (internal)`)
  await expect(share).toContainText('visible to everyone who can open this project')
  await expect(share).not.toContainText(`${batchOwner}/api`)
  await page.screenshot({ path: test.info().outputPath('connect-repositories-phone-share.png') })
  expect(bodies).toEqual([])
  await page.getByTestId('task-github-picker-share-confirm').click()
  await page.setViewportSize({ width: 390, height: 844 })

  for (const name of ['web', 'corp', 'api']) {
    await expect(card.getByTestId(`task-github-repo-${batchOwner}/${name}`)).toBeVisible()
  }
  await expect(connect).toHaveCount(0)
  // Only the confirmed private and internal repositories are sent with the confirmation; automatic import is off.
  // In the picker's order, which is GitHub's.
  expect([...bodies].sort((a, b) => a.repoId - b.repoId)).toEqual([
    { repoId: batchRepo.web, autoImport: false, confirmPrivate: true },
    { repoId: batchRepo.corp, autoImport: false, confirmPrivate: true },
    { repoId: batchRepo.api, autoImport: false },
  ])
  const connected = await connectionsOf(batchProjectId)
  expect(connected.map((item) => item.repoId).sort()).toEqual([batchRepo.web, batchRepo.corp, batchRepo.api].sort())
  expect(connected.every((item) => item.autoImport === false)).toBe(true)
  await expect(card.getByTestId('task-github-share-banner')).toHaveCount(0)

  // One of the next two fails: it is listed with its reason and stays picked, the other still connects. The search
  // that hid the failed row is cleared.
  await page.route('**/github/connections', async (route) => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().repoId === batchRepo.docs) {
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { code: 'GITHUB_UNAVAILABLE', message: 'GitHub is down' } }),
      })
      return
    }
    await route.continue()
  })
  await card.getByTestId('task-github-repos-connect').click()
  await expect(page.getByTestId(`task-github-picker-row-${batchOwner}/web`)).toContainText('Connected')
  await expect(picker('web')).toHaveCount(0)
  await picker('docs').check()
  await page.getByTestId('task-github-picker-search').fill('sdk')
  await picker('sdk').check()
  await connect.click()

  const docsRow = page.getByTestId(`task-github-picker-row-${batchOwner}/docs`)
  await expect(docsRow.getByTestId('task-github-picker-error')).toHaveText('Not connected: GitHub is down')
  await expect(page.getByTestId('task-github-picker-search')).toHaveValue('')
  await expect(picker('docs')).toBeChecked()
  await expect(page.getByTestId(`task-github-picker-row-${batchOwner}/sdk`)).toContainText('Connected')
  await expect(card.getByTestId(`task-github-repo-${batchOwner}/sdk`)).toBeVisible()
  await expect(connect).toHaveText('Connect 1 repository')
  await page.screenshot({ path: test.info().outputPath('connect-repositories-phone-failure.png') })

  // Retry once GitHub answers again.
  await page.unroute('**/github/connections')
  await connect.click()
  await expect(card.getByTestId(`task-github-repo-${batchOwner}/docs`)).toBeVisible()
  await expect(connect).toHaveCount(0)
  expect((await connectionsOf(batchProjectId)).map((item) => item.repoId).sort()).toEqual(
    [batchRepo.web, batchRepo.corp, batchRepo.api, batchRepo.docs, batchRepo.sdk].sort()
  )
})

test('leaving the page during a batch stops it before the next repository', async ({ page }) => {
  test.skip(!batchProjectId, 'Needs the project from the multi-select test')
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const active = await page.request.post('/api/projects/active', { data: { projectId: batchProjectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
  const bodies = recordConnectBodies(page)
  await openBatchPicker(page)

  // The first request is held until the admin has navigated away.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/github/connections', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await page.getByTestId(`task-github-picker-${batchOwner}/cli`).check()
  await page.getByTestId(`task-github-picker-${batchOwner}/app`).check()
  await page.getByTestId('task-github-picker-connect').click()
  await expect.poll(() => bodies.length).toBe(1)
  // A client-side navigation (no reload), like the back link or the project switcher.
  await page.evaluate(() =>
    (document.querySelector('#__nuxt') as any).__vue_app__.config.globalProperties.$router.push('/tasks')
  )
  await expect(page.getByTestId('task-github-repos')).toHaveCount(0)
  release()
  // The picker lists repositories by name, so the first request is either one; the other is never sent.
  const [first] = bodies.map((body) => body.repoId)
  const other = first === batchRepo.app ? batchRepo.cli : batchRepo.app
  await expect.poll(async () => (await connectionsOf(batchProjectId)).some((item) => item.repoId === first)).toBe(true)
  // Give a wrongly continuing batch time to send the next request.
  await page.waitForTimeout(1_500)
  expect(bodies).toHaveLength(1)
  expect((await connectionsOf(batchProjectId)).some((item) => item.repoId === other)).toBe(false)
  await page.unroute('**/github/connections')
})

test('Stop ends a batch after the current repository; one connected meanwhile is reported, not claimed', async ({
  page,
}) => {
  test.skip(!batchProjectId, 'Needs the project from the multi-select test')
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const active = await page.request.post('/api/projects/active', { data: { projectId: batchProjectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
  const bodies = recordConnectBodies(page)
  const card = await openBatchPicker(page)
  const picker = (name: string) => page.getByTestId(`task-github-picker-${batchOwner}/${name}`)

  // Another admin connects lib (auto-import on) after this picker loaded.
  await picker('lib').check()
  await picker('ops').check()
  await picker('zen').check()
  const elsewhere = await page.request.post(`/api/tasks/projects/${batchProjectId}/github/connections`, {
    data: { repoId: batchRepo.lib, autoImport: true },
  })
  expect(elsewhere.status(), await elsewhere.text()).toBe(201)
  bodies.length = 0

  // The second request is held so Stop can be pressed while it runs.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/github/connections', async (route) => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().repoId === batchRepo.ops) await held
    await route.continue()
  })
  await page.getByTestId('task-github-picker-connect').click()
  await expect(page.getByTestId('task-github-picker-count')).toHaveText('Connecting 2 of 3…')
  await page.getByTestId('task-github-picker-stop').click()
  release()

  // lib was refused (already connected): reported, unpicked, and its settings are the other admin's.
  const libRow = page.getByTestId(`task-github-picker-row-${batchOwner}/lib`)
  await expect(libRow.getByTestId('task-github-picker-note')).toContainText('Connected, but not by this request')
  await expect(page.getByTestId(`task-github-picker-row-${batchOwner}/ops`)).toContainText('Connected')
  // zen was never attempted and stays picked.
  await expect(picker('zen')).toBeChecked()
  await expect(page.getByTestId('task-github-picker-connect')).toHaveText('Connect 1 repository')
  expect(bodies.map((body) => body.repoId)).toEqual([batchRepo.lib, batchRepo.ops])
  const rows = await connectionsOf(batchProjectId)
  expect(rows.find((item) => item.repoId === batchRepo.lib)?.autoImport).toBe(true)
  expect(rows.some((item) => item.repoId === batchRepo.zen)).toBe(false)
  await expect(card.getByTestId(`task-github-repo-${batchOwner}/ops`)).toBeVisible()
  await page.unroute('**/github/connections')
})
