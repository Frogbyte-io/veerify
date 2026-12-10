import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '../../server/database/schema/github'
import { db } from './helpers/db'
import {
  createFakeIssueStore,
  FAKE_GITHUB_WAIT_MS,
  fakeLabel,
  issueWithLabelIds,
  renameFakeLabel,
  requireFakeGithubApp,
  signGithubWebhook,
  startFakeGithubApi,
  stopFakeGithubApi,
  type FakeGithubIssue,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Stage 08B: mapping GitHub labels to Tasks labels in a repository's Settings dialog, and mapped labels syncing both
 * ways on a linked issue. GitHub is the local fake API with an issue store; webhooks are signed fake deliveries.
 * Screenshots go to `E2E_SCREENSHOT_DIR` when it is set.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG = `e2e-gh-labels-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/web` }
const store = createFakeIssueStore()

let fakeGithub: Server | null = null
let projectId = ''
let taskKey = ''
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
    sender: { id: 7, login: 'reporter' },
    ...payload,
  })
  const response = await request.post('/api/github/app/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': signGithubWebhook(body),
    },
    data: body,
  })
  expect(response.status(), await response.text()).toBe(200)
}

const issueLabels = () =>
  store.issues
    .get(repo.full_name.toLowerCase())!
    .get(issue.number)!
    .labels.map((label) => label.name)
    .sort()

test.beforeAll(async () => {
  test.setTimeout(FAKE_GITHUB_WAIT_MS + 60_000)
  fakeGithub = await startFakeGithubApi({ [installationId]: [repo] }, store)
  for (const name of ['bug', 'frontend', 'docs', 'type:bug']) fakeLabel(store, repo.full_name, name)
})

test.afterAll(async ({ browser }) => {
  await stopFakeGithubApi(fakeGithub)
  const page = await browser.newPage()
  try {
    await db.delete(githubInstallation).where(eq(githubInstallation.installationId, installationId))
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
  }
})

async function setup(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (!projectId) {
    const created = await page.request.post('/api/projects', { data: { name: `E2E GitHub Labels ${RUN}`, slug: SLUG } })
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
      autoImport: false,
      repoVisibility: 'public',
    })
    // An existing Tasks label, and a task linked to an issue.
    const label = await page.request.post(`/api/tasks/projects/${projectId}/labels`, {
      data: { name: 'Frontend', color: '#2563eb' },
    })
    expect(label.ok(), await label.text()).toBeTruthy()
    const createdTask = await page.request.post(`/api/tasks/projects/${projectId}`, {
      data: { title: 'Labelled task' },
    })
    expect(createdTask.status(), await createdTask.text()).toBe(201)
    const task = (await createdTask.json()).data
    taskKey = task.key
    const at = new Date().toISOString()
    issue = {
      id: installationId + 500,
      node_id: `I_e2e_labels_${RUN}`,
      number: 1,
      title: 'Labelled task',
      body: '',
      state: 'open',
      state_reason: null,
      labels: [{ name: 'type:task' }],
      assignees: [],
      updated_at: at,
      created_at: at,
      user: { id: 7, login: 'reporter' },
    }
    store.issues.set(repo.full_name.toLowerCase(), new Map([[1, issue]]))
    await db.insert(taskGithubIssue).values({
      id: randomUUID(),
      taskId: task.id,
      installationRowId,
      repoId: repo.id,
      repoFullName: repo.full_name,
      issueNumber: 1,
      issueId: issue.id,
      issueNodeId: issue.node_id,
      state: 'linked',
      snapTitle: issue.title,
      snapBody: '',
      snapOpen: true,
      snapTypeLabel: 'task',
      snapPriorityLabel: 'none',
      remoteUpdatedAt: new Date(at),
    })
  }
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function openLabels(page: Page) {
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-github-repo-${repo.full_name}`)
  await row.getByTestId('task-github-repo-settings-open').click({ timeout: 90_000 })
  const section = page.getByTestId('task-github-label-mapping')
  await expect(section.getByTestId('task-github-label-row-bug')).toBeVisible({ timeout: 30_000 })
  return section
}

test('an admin maps GitHub labels: create one, pick an existing one; type labels are reserved', async ({ page }) => {
  test.slow()
  await setup(page)
  const section = await openLabels(page)
  await expect(section.getByTestId('task-github-label-reserved-type:bug')).toHaveText('Sets the task type')
  await section.getByTestId('task-github-label-select-bug').selectOption('create')
  await expect(section.getByTestId('task-github-label-select-bug')).toHaveValue(/^label:/)
  const frontendOption = section
    .getByTestId('task-github-label-select-frontend')
    .locator('option', { hasText: /^Frontend$/ })
  await section
    .getByTestId('task-github-label-select-frontend')
    .selectOption({ value: (await frontendOption.getAttribute('value'))! })
  await expect(section.getByTestId('task-github-label-select-frontend')).toHaveValue(/^label:/)
  await shot(page, '08b-label-mapping')
})

test('a mapped label added on GitHub shows on the task; one added on the task reaches the issue', async ({ page }) => {
  test.slow()
  await setup(page)
  issue.labels.push({ name: 'bug' })
  issue.updated_at = new Date().toISOString()
  await deliver(page.request, 'issues', {
    action: 'labeled',
    issue: issueWithLabelIds(store, repo.full_name, issue),
    label: fakeLabel(store, repo.full_name, 'bug'),
  })
  await page.goto(`/tasks/${taskKey}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const chips = page.getByTestId('task-labels')
  await expect(chips.getByTestId('task-label-chip-bug')).toBeVisible({ timeout: 30_000 })

  const picker = page.getByTestId('task-label-picker')
  await picker.click()
  await page.getByTestId('task-label-picker-option-Frontend').click()
  await expect(chips.getByTestId('task-label-chip-Frontend')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect.poll(issueLabels, { timeout: 60_000 }).toEqual(['bug', 'frontend', 'type:task'])
  expect(store.writes).toContain('GRAPHQL addLabelsToLabelable')
})

test('a rename on GitHub keeps the mapping; map all by name maps the rest', async ({ page }) => {
  test.slow()
  await setup(page)
  const renamed = renameFakeLabel(store, repo.full_name, 'bug', 'defect')
  await deliver(page.request, 'label', { action: 'edited', label: renamed, changes: { name: { from: 'bug' } } })
  await page.goto(`/tasks/${taskKey}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  // The Tasks label keeps its own name.
  await expect(page.getByTestId('task-labels').getByTestId('task-label-chip-bug')).toBeVisible({ timeout: 30_000 })

  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  await page
    .getByTestId(`task-github-repo-${repo.full_name}`)
    .getByTestId('task-github-repo-settings-open')
    .click({ timeout: 90_000 })
  const section = page.getByTestId('task-github-label-mapping')
  await expect(section.getByTestId('task-github-label-select-defect')).toHaveValue(/^label:/, { timeout: 30_000 })
  await section.getByTestId('task-github-labels-map-all').click()
  await expect(section.getByTestId('task-github-labels-map-all-confirm')).toContainText('Creates 1: docs')
  await section.getByTestId('task-github-labels-map-all-confirm-button').click()
  await expect(section.getByTestId('task-github-label-select-docs')).toHaveValue(/^label:/, { timeout: 30_000 })
  await expect(section.getByTestId('task-github-labels-map-all')).toHaveCount(0)
})
