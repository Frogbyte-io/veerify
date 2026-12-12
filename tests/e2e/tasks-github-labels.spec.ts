import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { and, eq, inArray } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import {
  githubInstallation,
  githubLabelMapping,
  githubRepoConnection,
  githubWebhookDelivery,
  taskGithubIssue,
} from '../../server/database/schema/github'
import { task, taskProjectSettings } from '../../server/database/schema/tasks'
import { db } from './helpers/db'
import {
  createFakeIssueStore,
  FAKE_GITHUB_WAIT_MS,
  fakeLabel,
  issueOut,
  renameFakeLabel,
  requireFakeGithubApp,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
  type FakeGithubIssue,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'
import { openProjectTasks } from './helpers/tasks-user'

/**
 * Stage 08B: GitHub label mapping in Repository settings, and mapped labels syncing both ways. An admin maps `bug` by
 * creating a label and `frontend` to an existing one; `type:bug` shows reserved; a mapped label added on GitHub shows
 * on the card; a mapped label added on the task page reaches the (fake) issue while an unmapped one never does; a
 * rename on GitHub keeps the mapping; Map all by name maps the rest. GitHub is the local fake API.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const PAGE_LOAD = 90_000

const RUN = Date.now()
const SLUG = `e2e-gh-labels-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/labels` }
const store = createFakeIssueStore()
const deliveryIds: string[] = []

let fakeGithub: Server | null = null
let projectId = ''
let connectionId = ''
let taskId = ''
let taskKey = ''
let localLabelId = ''
let issue: FakeGithubIssue

test.describe.configure({ mode: 'serial' })
requireFakeGithubApp()

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SCREENSHOT_DIR
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false })
}

async function deliver(request: APIRequestContext, event: string, payload: Record<string, unknown>) {
  const body = JSON.stringify({
    installation: { id: installationId },
    repository: { id: repo.id, full_name: repo.full_name, visibility: 'public' },
    sender: { id: 1, login: 'someone' },
    ...payload,
  })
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

async function mappingOf(githubLabelId: number) {
  const [row] = await db
    .select()
    .from(githubLabelMapping)
    .where(and(eq(githubLabelMapping.connectionId, connectionId), eq(githubLabelMapping.githubLabelId, githubLabelId)))
  return row ?? null
}

async function openLabelMapping(page: Page) {
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-github-repo-${repo.full_name}`)
  await row.getByTestId('task-github-repo-settings-open').click({ timeout: PAGE_LOAD })
  const dialog = page.getByTestId('task-github-repo-settings')
  const mapping = dialog.getByTestId('task-github-label-mapping')
  await expect(mapping.getByTestId('task-github-labels')).toBeVisible({ timeout: PAGE_LOAD })
  return { dialog, mapping }
}

test.beforeAll(async () => {
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  for (const [name, color] of [
    ['bug', 'd73a4a'],
    ['frontend', '0e8a16'],
    ['docs', '0075ca'],
    ['type:bug', 'ededed'],
  ] as const) {
    fakeLabel(store, repo.full_name, name, color)
  }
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

test('an admin maps labels; type labels are reserved', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['feedbackEnabled'], name: `E2E GitHub Labels ${RUN}`, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  projectId = (await created.json()).data.project.id
  const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
  expect(on.ok(), await on.text()).toBeTruthy()
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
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
  connectionId = randomUUID()
  await db.insert(githubRepoConnection).values({
    id: connectionId,
    projectId,
    installationRowId,
    repoId: repo.id,
    repoFullName: repo.full_name,
    isDefault: true,
    autoImport: false,
    repoVisibility: 'public',
  })
  // A task linked to an issue of the repository.
  const frontend = await page.request.post(`/api/tasks/projects/${projectId}/labels`, {
    data: { name: 'Frontend', color: '#3b82f6' },
  })
  expect(frontend.status(), await frontend.text()).toBe(201)
  const local = await page.request.post(`/api/tasks/projects/${projectId}/labels`, { data: { name: 'Local only' } })
  expect(local.status(), await local.text()).toBe(201)
  localLabelId = (await local.json()).data.id
  const createdTask = await page.request.post(`/api/tasks/projects/${projectId}`, { data: { title: 'Linked task' } })
  expect(createdTask.status(), await createdTask.text()).toBe(201)
  taskId = (await createdTask.json()).data.id
  const issues = new Map<number, FakeGithubIssue>()
  issue = {
    id: installationId + 100,
    node_id: `I_e2e_labels_${RUN}`,
    number: 1,
    title: 'Linked task',
    body: '',
    state: 'open',
    state_reason: null,
    labels: [],
    assignees: [],
    updated_at: new Date().toISOString(),
  }
  issues.set(1, issue)
  store.issues.set(repo.full_name.toLowerCase(), issues)
  await db.insert(taskGithubIssue).values({
    id: randomUUID(),
    taskId,
    installationRowId,
    repoId: repo.id,
    repoFullName: repo.full_name,
    issueNumber: 1,
    issueId: issue.id,
    issueNodeId: issue.node_id,
    state: 'linked',
    snapTitle: 'Linked task',
    snapBody: '',
    snapOpen: true,
    snapTypeLabel: 'task',
    snapPriorityLabel: 'none',
    remoteUpdatedAt: new Date(issue.updated_at),
  })
  const [keyRow] = await db
    .select({ number: task.number, key: taskProjectSettings.key })
    .from(task)
    .innerJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(eq(task.id, taskId))
  taskKey = `${keyRow!.key}-${keyRow!.number}`

  const { mapping } = await openLabelMapping(page)
  const bug = fakeLabel(store, repo.full_name, 'bug')
  const front = fakeLabel(store, repo.full_name, 'frontend')
  const typeBug = fakeLabel(store, repo.full_name, 'type:bug')
  await expect(mapping.getByTestId(`task-github-label-${typeBug.id}`)).toContainText('Sets the task type')
  await expect(mapping.getByTestId(`task-github-label-select-${typeBug.id}`)).toHaveCount(0)

  await mapping.getByTestId(`task-github-label-select-${bug.id}`).selectOption('create')
  await expect.poll(async () => (await mappingOf(bug.id))?.githubLabelName ?? null).toBe('bug')
  const frontendId = (await frontend.json()).data.id
  await mapping.getByTestId(`task-github-label-select-${front.id}`).selectOption(`label:${frontendId}`)
  await expect.poll(async () => (await mappingOf(front.id))?.taskLabelId ?? null).toBe(frontendId)
  await expect(mapping.getByTestId(`task-github-label-select-${front.id}`)).toHaveValue(`label:${frontendId}`)
  await shot(page, '08b-label-mapping')
})

test('a mapped label added on GitHub shows on the card', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  issue.labels.push({ name: 'bug' })
  issue.updated_at = new Date(Date.now() + 2_000).toISOString()
  await deliver(page.request, 'issues', { action: 'labeled', issue: issueOut(store, repo.full_name, issue) })
  await openProjectTasks(page, projectId)
  await expect(page.getByTestId(`task-card-${taskKey}`).getByTestId('task-label-chip-bug')).toBeVisible({
    timeout: PAGE_LOAD,
  })
})

test('a mapped label added on the task page reaches the issue; an unmapped one never does', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  await page.goto(`/tasks/${taskKey}`, { waitUntil: 'domcontentloaded' })
  const picker = page.getByTestId('task-label-picker')
  await picker.click({ timeout: PAGE_LOAD })
  await page.getByTestId('task-label-picker-option-Frontend').click()
  const chips = page.getByTestId('task-labels')
  await expect(chips.getByTestId('task-label-chip-Frontend')).toBeVisible({ timeout: PAGE_LOAD })
  // An unmapped label (through the API, as any other client would).
  const local = await page.request.patch(`/api/tasks/projects/${projectId}/${taskKey}`, {
    data: { addLabelIds: [localLabelId] },
  })
  expect(local.ok(), await local.text()).toBeTruthy()
  await expect
    .poll(() => issue.labels.map((label) => label.name).sort(), { timeout: 30_000 })
    .toEqual(['bug', 'frontend'])
  expect(store.writes.some((write) => write.startsWith('GRAPHQL addLabelsToLabelable'))).toBe(true)
  expect(issue.labels.some((label) => label.name.toLowerCase().includes('local'))).toBe(false)
})

test('a rename on GitHub keeps the mapping; Map all by name maps the rest', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const renamed = renameFakeLabel(store, repo.full_name, 'bug', 'defect')
  await deliver(page.request, 'label', { action: 'edited', label: renamed, changes: { name: { from: 'bug' } } })
  await expect.poll(async () => (await mappingOf(renamed.id))?.githubLabelName ?? null).toBe('defect')

  const { mapping } = await openLabelMapping(page)
  await expect(mapping.getByTestId(`task-github-label-${renamed.id}`)).toContainText('defect')
  await mapping.getByTestId('task-github-labels-map-all').click()
  const confirm = mapping.getByTestId('task-github-labels-map-all-confirm')
  await expect(confirm).toContainText('Map 1 label by name?')
  await expect(confirm).toContainText('docs')
  await shot(page, '08b-label-map-all')
  await confirm.getByTestId('task-github-labels-map-all-run').click()
  const docs = fakeLabel(store, repo.full_name, 'docs')
  await expect.poll(async () => (await mappingOf(docs.id))?.githubLabelName ?? null).toBe('docs')
  await expect(confirm).toHaveCount(0)

  // The chip keeps the Tasks label's own name.
  await openProjectTasks(page, projectId)
  await expect(page.getByTestId(`task-card-${taskKey}`).getByTestId('task-label-chip-bug')).toBeVisible({
    timeout: PAGE_LOAD,
  })
})

test('Map all by name counts the label cap; an unreadable repository shows its reason without a retry', async ({
  page,
}) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const docs = fakeLabel(store, repo.full_name, 'docs')
  fakeLabel(store, repo.full_name, 'needs-triage')
  // Unmapped again, and the project at its label cap (the project's label list as the page reads it).
  const unmapped = await page.request.put(
    `/api/tasks/projects/${projectId}/github/connections/${connectionId}/label-mappings/${docs.id}`,
    { data: { target: 'none' } }
  )
  expect(unmapped.ok(), await unmapped.text()).toBeTruthy()
  const own = (await (await page.request.get(`/api/tasks/projects/${projectId}/labels`)).json()).data as {
    id: string
    name: string
  }[]
  const full = [
    ...own,
    ...Array.from({ length: 200 - own.length }, (_, index) => ({
      id: `filler-${index}`,
      projectId,
      name: `Filler ${index}`,
      color: '#64748b',
      taskCount: 0,
    })),
  ]
  await page.route(`**/api/tasks/projects/${projectId}/labels`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: full }),
        })
      : route.continue()
  )
  const { mapping } = await openLabelMapping(page)
  await mapping.getByTestId('task-github-labels-map-all').click()
  const confirm = mapping.getByTestId('task-github-labels-map-all-confirm')
  // `docs` maps to its namesake; `needs-triage` would need a new label, past the cap.
  await expect(confirm).toContainText('Skipped (the project has 200 labels at most): needs-triage')
  await page.unroute(`**/api/tasks/projects/${projectId}/labels`)

  // GitHub cannot be read for this repository now (409): a note, no retry.
  const labelsUrl = `**/api/tasks/projects/${projectId}/github/connections/${connectionId}/labels`
  await page.route(labelsUrl, (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 409,
        data: {
          success: false,
          error: { code: 'CONFLICT', message: 'The GitHub app cannot reach this repository right now' },
        },
      }),
    })
  )
  try {
    await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
    await page
      .getByTestId(`task-github-repo-${repo.full_name}`)
      .getByTestId('task-github-repo-settings-open')
      .click({ timeout: PAGE_LOAD })
    const note = page.getByTestId('task-github-labels-unavailable')
    await expect(note).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('task-github-label-mapping').getByRole('button', { name: 'Try again' })).toHaveCount(
      0
    )
  } finally {
    await page.unroute(labelsUrl)
  }
})

test('a mapping GitHub has not confirmed shows it is waiting', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post(`/api/tasks/projects/${projectId}/labels`, { data: { name: 'Pending one' } })
  expect(created.status(), await created.text()).toBe(201)
  const triage = fakeLabel(store, repo.full_name, 'needs-triage')
  const mappingId = randomUUID()
  await db.insert(githubLabelMapping).values({
    id: mappingId,
    connectionId,
    repoId: repo.id,
    githubLabelId: triage.id,
    githubLabelNodeId: triage.node_id,
    githubLabelName: triage.name,
    taskLabelId: (await created.json()).data.id,
    verifiedAt: null,
  })
  store.failLabelNodes = true
  try {
    const { mapping } = await openLabelMapping(page)
    await expect(
      mapping.getByTestId(`task-github-label-${triage.id}`).getByTestId('task-github-label-pending')
    ).toHaveText('Waiting for GitHub to confirm the label')
  } finally {
    store.failLabelNodes = false
    await db.delete(githubLabelMapping).where(eq(githubLabelMapping.id, mappingId))
  }
})

test('phone: the label mapping fits the dialog', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const { dialog, mapping } = await openLabelMapping(page)
  const docs = fakeLabel(store, repo.full_name, 'docs')
  const select = mapping.getByTestId(`task-github-label-select-${docs.id}`)
  await select.scrollIntoViewIfNeeded()
  await expect(select).toBeVisible()
  const box = await select.boundingBox()
  const frame = await dialog.boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width + 1)
  await shot(page, '08b-label-mapping-phone')
})
