import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { openProjectTasks } from './helpers/tasks-user'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { and, eq, inArray } from 'drizzle-orm'
import { account } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubRepoConnection,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task, taskProjectSettings } from '../../server/database/schema/tasks'
import { db } from './helpers/db'
import {
  FAKE_GITHUB_WAIT_MS,
  requireFakeGithubApp,
  setRepoAutoImport,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'
import { cleanupWorkspaceMember, createWorkspaceMember, type WorkspaceMemberFixture } from './helpers/workspace-members'

/**
 * Stage 07A: GitHub issues become tasks. Connecting without an auto-import question (it starts off and is turned on
 * per repository), connections made before it counting as off, issues (signed, fake webhooks) appearing on the board, closing and deleting them on
 * GitHub, the issue link on the task page and a paused link. GitHub is a local fake API
 * (tests/e2e/helpers/github-app.ts); the installation is seeded in the database.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG = `e2e-gh-sync-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = {
  web: { id: installationId + 1, full_name: `acme-${RUN}/web` },
  yes: { id: installationId + 2, full_name: `acme-${RUN}/legacy-yes` },
  no: { id: installationId + 3, full_name: `acme-${RUN}/legacy-no` },
  secret: { id: installationId + 4, full_name: `acme-${RUN}/secret`, private: true },
}
const memberGithubId = installationId + 50
let nextIssue = 1

let fakeGithub: Server | null = null
let projectId = ''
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

function issue(overrides: Record<string, unknown> = {}) {
  const number = nextIssue++
  return {
    id: installationId + 1000 + number,
    node_id: `I_e2e_${RUN}_${number}`,
    number,
    title: `Issue ${number} from GitHub`,
    body: 'Reported on GitHub',
    state: 'open',
    labels: [{ name: 'type:bug' }],
    assignees: [{ id: memberGithubId, login: 'e2e-member-gh' }],
    updated_at: new Date(Date.now() + number * 1000).toISOString(),
    ...overrides,
  }
}

const sender = { id: memberGithubId, login: 'e2e-member-gh' }

/** The key of the task linked to an issue, or null. */
async function taskKeyOf(nodeId: string): Promise<string | null> {
  const [row] = await db
    .select({ number: task.number, key: taskProjectSettings.key })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(eq(taskGithubIssue.issueNodeId, nodeId))
  return row ? `${row.key}-${row.number}` : null
}

test.beforeAll(async () => {
  // Another GitHub spec may hold the fake API for a while (startFakeGithubApi waits for it).
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  fakeGithub = await startFakeGithubApi({ [installationId]: [repo.web, repo.yes, repo.no, repo.secret] })
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    // Removing the installation removes its connections; the project's tasks go with the project.
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    if (deliveryIds.length) {
      await db.delete(githubWebhookDelivery).where(inArray(githubWebhookDelivery.deliveryId, deliveryIds))
    }
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
    if (member) await cleanupWorkspaceMember(member)
  }
})

test('connected repositories start without auto-import; turned on, assigned issues appear, close and break', async ({
  page,
}) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E GitHub Sync ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const [row] = await db
    .select({ organizationId: project.organizationId })
    .from(project)
    .where(eq(project.id, projectId))
  await db.insert(githubInstallation).values({
    id: randomUUID(),
    organizationId: row.organizationId,
    installationId,
    accountId: installationId,
    accountLogin: `acme-${RUN}`,
    accountType: 'Organization',
    repositorySelection: 'selected',
  })
  // A workspace member with a GitHub account: issues assigned to them on GitHub are theirs.
  member = await createWorkspaceMember(page.request)
  const now = new Date()
  await db.insert(account).values({
    id: randomUUID(),
    accountId: String(memberGithubId),
    providerId: 'github',
    userId: member.userId,
    createdAt: now,
    updatedAt: now,
  })
  await login(page)

  // The API refuses a connection without an answer.
  const unanswered = await page.request.post(`/api/tasks/projects/${projectId}/github/connections`, {
    data: { repoId: repo.web.id },
  })
  expect(unanswered.status()).toBe(400)

  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-github-repos')
  await expect(card.getByTestId('task-github-repos-empty')).toBeVisible({ timeout: 90_000 })
  await card.getByTestId('task-github-repos-connect').click()
  const connect = page.getByTestId('task-github-picker-connect')
  // The dialog asks nothing about automatic import: a selection is enough.
  await expect(connect).toBeDisabled()
  await expect(page.getByTestId('task-github-picker-auto-yes')).toHaveCount(0)
  await page.getByTestId(`task-github-picker-${repo.web.full_name}`).check()
  await expect(connect).toBeEnabled()
  await connect.click()
  // New connections start with automatic import off; it is turned on per repository in the card.
  const web = card.getByTestId(`task-github-repo-${repo.web.full_name}`)
  // Steps after a round trip to the fake GitHub API get more than the default 5 s: under --workers=2 load they can
  // take longer (#188).
  await expect(web.getByTestId('task-github-repo-summary')).toContainText('no automatic import', { timeout: 30_000 })
  await setRepoAutoImport(page, web, true)
  await expect(web.getByTestId('task-github-repo-summary')).toContainText('imports assigned issues', {
    timeout: 30_000,
  })

  // A private repository connects only after confirming that its issues become visible to the whole project.
  await card.getByTestId('task-github-repos-connect').click()
  await page.getByTestId(`task-github-picker-${repo.secret.full_name}`).check()
  await page.getByTestId('task-github-picker-connect').click()
  await expect(page.getByTestId('task-github-picker-share')).toContainText(
    'visible to everyone who can open this project',
    { timeout: 30_000 }
  )
  await page.getByTestId('task-github-picker-share-confirm').click()
  await expect(
    card.getByTestId(`task-github-repo-${repo.secret.full_name}`).getByTestId('task-github-repo-shared')
  ).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('task-github-share-banner')).toHaveCount(0)

  // An issue opened on GitHub and assigned to the member becomes a task on the board.
  const opened = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: opened, repository: repo.web, sender })
  const key = await taskKeyOf(opened.node_id)
  expect(key).not.toBeNull()
  await openProjectTasks(page, projectId)
  const backlogCard = page.getByTestId('task-cross-column-backlog').getByTestId(`task-card-${key}`)
  await expect(backlogCard).toBeVisible({ timeout: 90_000 })
  await expect(backlogCard.getByTestId('task-github-number')).toContainText(`#${opened.number}`)

  // Closed on GitHub: the card moves to Done.
  await deliver(page.request, 'issues', {
    action: 'closed',
    issue: {
      ...opened,
      state: 'closed',
      state_reason: 'completed',
      updated_at: new Date(Date.now() + 60_000).toISOString(),
    },
    repository: repo.web,
    sender,
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-cross-column-done').getByTestId(`task-card-${key}`)).toBeVisible({
    timeout: 90_000,
  })

  // The task page links to the issue.
  await page.goto(`/tasks/${key}`, { waitUntil: 'domcontentloaded' })
  const section = page.getByTestId('task-github-issue')
  await expect(section.getByTestId('task-github-issue-link')).toHaveAttribute(
    'href',
    `https://github.invalid/${repo.web.full_name}/issues/${opened.number}`,
    { timeout: 90_000 }
  )
  await expect(section.getByTestId('task-github-sync')).toHaveText('Synced with GitHub.', { timeout: 30_000 })
  await expect(page.getByTestId('task-move-to-personal')).toHaveCount(0)

  // Deleted on GitHub: the task stays, with the badge.
  const doomed = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: doomed, repository: repo.web, sender })
  await deliver(page.request, 'issues', { action: 'deleted', issue: doomed, repository: repo.web, sender })
  const doomedKey = await taskKeyOf(doomed.node_id)
  await openProjectTasks(page, projectId)
  await expect(page.getByTestId(`task-card-${doomedKey}`).getByTestId('task-github-badge-broken')).toHaveText(
    'Issue deleted',
    { timeout: 90_000 }
  )
})

test('a link whose repository lost access shows Not syncing', async ({ page }) => {
  test.skip(!projectId, 'Needs the project from the first test')
  await login(page)
  const paused = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: paused, repository: repo.web, sender })
  const key = await taskKeyOf(paused.node_id)
  await deliver(page.request, 'installation_repositories', {
    action: 'removed',
    installation: { id: installationId, repository_selection: 'selected' },
    repositories_removed: [repo.web],
  })
  await page.goto(`/tasks/${key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-github-sync')).toContainText('Not syncing', { timeout: 90_000 })
  await expect(page.getByTestId('task-github-badge-not_syncing')).toBeVisible()
  // Back on GitHub: syncing again.
  await deliver(page.request, 'installation_repositories', {
    action: 'added',
    installation: { id: installationId, repository_selection: 'selected' },
    repositories_added: [repo.web],
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-github-sync')).toHaveText('Synced with GitHub.', { timeout: 90_000 })
})

test('connections made before auto-import count as off until the per-repository switch turns it on', async ({
  page,
}) => {
  test.skip(!projectId, 'Needs the project from the first test')
  // Two connections as Stage 06B left them: no answer.
  const [installation] = await db
    .select({ id: githubInstallation.id })
    .from(githubInstallation)
    .where(eq(githubInstallation.installationId, installationId))
  await db.insert(githubRepoConnection).values(
    [repo.yes, repo.no].map((item) => ({
      id: randomUUID(),
      projectId,
      installationRowId: installation.id,
      repoId: item.id,
      repoFullName: item.full_name,
      isDefault: true,
    }))
  )
  await login(page)

  // No answer: nothing is imported.
  const early = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: early, repository: repo.yes, sender })
  expect(await taskKeyOf(early.node_id)).toBeNull()

  // No banner asks about it; the card shows them as off, and an admin turns one on.
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-github-repos')
  const yesRow = card.getByTestId(`task-github-repo-${repo.yes.full_name}`)
  await expect(yesRow.getByTestId('task-github-repo-summary')).toContainText('no automatic import', {
    timeout: 90_000,
  })
  await expect(page.getByTestId('task-github-auto-banner')).toHaveCount(0)
  await setRepoAutoImport(page, yesRow, true)
  await expect(yesRow.getByTestId('task-github-repo-summary')).toContainText('imports assigned issues')

  // Their visibility is unknown (no delivery said yet): nothing syncs until an admin confirms sharing.
  const share = page.getByTestId('task-github-share-banner')
  await expect(share.getByTestId(`task-github-share-banner-${repo.no.full_name}`)).toBeVisible()
  await share
    .getByTestId(`task-github-share-banner-${repo.yes.full_name}`)
    .getByTestId('task-github-share-banner-confirm')
    .click()
  await expect(share.getByTestId(`task-github-share-banner-${repo.yes.full_name}`)).toHaveCount(0)
  // Shared too, so only the missing answer keeps its issues out.
  await share
    .getByTestId(`task-github-share-banner-${repo.no.full_name}`)
    .getByTestId('task-github-share-banner-confirm')
    .click()
  // The card hides its banners while it reloads: check what was stored, then wait for the reloaded row.
  await expect
    .poll(async () => {
      const rows = await db
        .select({ contentSharedAt: githubRepoConnection.contentSharedAt })
        .from(githubRepoConnection)
        .where(
          and(
            eq(githubRepoConnection.projectId, projectId),
            inArray(githubRepoConnection.repoId, [repo.yes.id, repo.no.id])
          )
        )
      return rows.filter((item) => item.contentSharedAt !== null).length
    })
    .toBe(2)
  const noRow = card.getByTestId(`task-github-repo-${repo.no.full_name}`)
  await expect(noRow.getByTestId('task-github-repo-not-shared')).toHaveCount(0)
  await expect(noRow).toBeVisible()
  await expect(share).toHaveCount(0)
  // No on a connection without an answer is already the state shown: nothing is sent.
  const patches: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().includes('/github/connections/')) patches.push(request.url())
  })
  await noRow.getByTestId('task-github-repo-settings-open').click()
  const settings = page.getByTestId('task-github-repo-settings')
  await expect(settings.getByTestId('task-github-repo-settings-auto')).toHaveAttribute('data-state', 'unchecked')
  await expect(settings.getByTestId('task-github-repo-settings-save')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  expect(patches).toEqual([])
  const answers = await db
    .select({ repoId: githubRepoConnection.repoId, autoImport: githubRepoConnection.autoImport })
    .from(githubRepoConnection)
    .where(
      and(
        eq(githubRepoConnection.projectId, projectId),
        inArray(githubRepoConnection.repoId, [repo.yes.id, repo.no.id])
      )
    )
  expect(Object.fromEntries(answers.map((item) => [item.repoId, item.autoImport]))).toEqual({
    [repo.yes.id]: true,
    [repo.no.id]: null,
  })

  const yes = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: yes, repository: repo.yes, sender })
  expect(await taskKeyOf(yes.node_id)).not.toBeNull()
  const no = issue()
  await deliver(page.request, 'issues', { action: 'opened', issue: no, repository: repo.no, sender })
  expect(await taskKeyOf(no.node_id)).toBeNull()
})

test('a project member sees the auto-import choice read-only', async ({ browser }) => {
  test.skip(!projectId || !member, 'Needs the project and member from the first test')
  await db
    .update(githubRepoConnection)
    .set({ autoImport: null })
    .where(and(eq(githubRepoConnection.projectId, projectId), eq(githubRepoConnection.repoId, repo.no.id)))
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    await login(page, { email: member!.email, password: member!.password })
    const change = await page.request.patch(`/api/tasks/projects/${projectId}/github/connections/${randomUUID()}`, {
      data: { autoImport: true },
    })
    expect(change.status()).toBe(403)
    await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId('task-github-repos')
    const web = card.getByTestId(`task-github-repo-${repo.web.full_name}`)
    await expect(web.getByTestId('task-github-repo-summary')).toContainText('imports assigned issues', {
      timeout: 90_000,
    })
    await expect(
      card.getByTestId(`task-github-repo-${repo.no.full_name}`).getByTestId('task-github-repo-summary')
    ).toContainText('no automatic import')
    // The settings dialog is read-only for members.
    await web.getByTestId('task-github-repo-settings-open').click()
    const settings = page.getByTestId('task-github-repo-settings')
    await expect(settings.getByTestId('task-github-repo-settings-auto')).toBeDisabled()
    await expect(settings.getByTestId('task-github-repo-settings-save')).toHaveCount(0)
  } finally {
    await context.close()
  }
})
