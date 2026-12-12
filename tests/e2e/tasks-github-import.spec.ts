import { randomInt, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { expect, test, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { project } from '../../server/database/schema/feedback'
import { githubInstallation, githubRepoConnection, taskGithubIssue } from '../../server/database/schema/github'
import { task, taskProjectSettings } from '../../server/database/schema/tasks'
import { db } from './helpers/db'
import {
  createFakeIssueStore,
  FAKE_GITHUB_WAIT_MS,
  requireFakeGithubApp,
  startFakeGithubApi,
  stopFakeGithubApi,
  type FakeGithubIssue,
} from './helpers/github-app'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Stage 07C: a repository's Settings dialog (sync direction with the one-way warning, defaults for imported issues)
 * and the pick-and-import page (filter, pick, import to Backlog). GitHub is the local fake API with an issue store.
 * Screenshots go to `E2E_SCREENSHOT_DIR` when it is set.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const SLUG = `e2e-gh-import-${RUN}`
const installationId = randomInt(1e12, 2 ** 46)
const repo = { id: installationId + 1, full_name: `acme-${RUN}/web` }
const ownerGithub = { id: installationId + 50, login: `e2e-owner-${RUN}` }
const store = createFakeIssueStore()

let fakeGithub: Server | null = null
let projectId = ''
let connectionId = ''

test.describe.configure({ mode: 'serial' })
requireFakeGithubApp()

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SCREENSHOT_DIR
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false })
}

function addIssue(number: number, overrides: Partial<FakeGithubIssue> = {}) {
  const issues = store.issues.get(repo.full_name.toLowerCase()) ?? new Map<number, FakeGithubIssue>()
  store.issues.set(repo.full_name.toLowerCase(), issues)
  const at = new Date(Date.now() - (100 - number) * 60_000).toISOString()
  const issue: FakeGithubIssue = {
    id: installationId + 1000 + number,
    node_id: `I_e2e_import_${RUN}_${number}`,
    number,
    title: `Issue ${number} from GitHub`,
    body: 'Reported on GitHub',
    state: 'open',
    state_reason: null,
    labels: [],
    assignees: [],
    updated_at: at,
    created_at: at,
    user: { id: 7, login: 'reporter' },
    ...overrides,
  }
  issues.set(number, issue)
  return issue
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
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (projectId) await deleteProjectViaApi(page.request, SLUG)
  } finally {
    await page.close()
  }
})

async function setup(page: Page) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E GitHub Import ${RUN}`, slug: SLUG },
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
  }
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

test('repository settings: one-way warns what is not sent back, and the defaults are saved', async ({ page }) => {
  test.slow()
  await setup(page)
  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  const row = page.getByTestId(`task-github-repo-${repo.full_name}`)
  await expect(row.getByTestId('task-github-repo-summary')).toHaveText('Two-way · no automatic import', {
    timeout: 90_000,
  })
  await row.getByTestId('task-github-repo-settings-open').click()
  const dialog = page.getByTestId('task-github-repo-settings')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('task-github-repo-settings-save')).toBeDisabled()
  await expect(dialog.getByTestId('task-github-repo-settings-one-way')).toHaveCount(0)
  await shot(page, '07c-repo-settings')

  await dialog.getByTestId('task-github-repo-settings-direction').selectOption('from_github')
  const warning = dialog.getByTestId('task-github-repo-settings-one-way')
  await expect(warning).toContainText('Changes made in Veerify will not sync back to GitHub')
  await expect(warning).toContainText('Comments')
  // The longer explanations are behind the help buttons.
  await dialog.getByRole('button', { name: 'About Sync direction' }).click()
  await expect(page.getByText('Veerify follows GitHub and never writes to this repository.')).toBeVisible()
  // Past the popover's fade-in.
  await page.waitForTimeout(400)
  await shot(page, '07c-repo-settings-help')
  await page.keyboard.press('Escape')
  await expect(warning).toContainText('Deleting a task (its issue stays open)')
  await dialog.getByTestId('task-github-repo-settings-type').selectOption('bug')
  await dialog.getByTestId('task-github-repo-settings-priority').selectOption('high')
  await dialog.getByTestId('task-github-repo-settings-auto').click()
  await warning.scrollIntoViewIfNeeded()
  await shot(page, '07c-repo-settings-one-way')
  await dialog.getByTestId('task-github-repo-settings-save').click()
  await expect(dialog).toHaveCount(0)
  await expect(row.getByTestId('task-github-repo-summary')).toHaveText(
    'One-way (GitHub → Veerify) · imports assigned issues'
  )
  const [stored] = await db.select().from(githubRepoConnection).where(eq(githubRepoConnection.id, connectionId))
  expect(stored).toMatchObject({
    syncDirection: 'from_github',
    defaultType: 'bug',
    defaultPriority: 'high',
    autoImport: true,
  })

  // Back to two-way for the picker test; the warning goes with it.
  await row.getByTestId('task-github-repo-settings-open').click()
  await dialog.getByTestId('task-github-repo-settings-direction').selectOption('both')
  await expect(dialog.getByTestId('task-github-repo-settings-one-way')).toHaveCount(0)
  await dialog.getByTestId('task-github-repo-settings-auto').click()
  await dialog.getByTestId('task-github-repo-settings-save').click()
  await expect(dialog).toHaveCount(0)
  await expect(row.getByTestId('task-github-repo-summary')).toHaveText('Two-way · no automatic import')
})

test('the Tasks page asks someone without GitHub to connect it, until they dismiss it', async ({ page }) => {
  await setup(page)
  await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
  const banner = page.getByTestId('tasks-github-connect')
  await expect(banner).toContainText('Connect GitHub to see your GitHub assignments in My tasks', {
    timeout: 30_000,
  })
  await expect(banner.getByTestId('tasks-github-connect-scope')).toHaveText(
    'Covers issues in the 1 GitHub repository connected to your Veerify projects.'
  )
  await banner.getByTestId('tasks-github-connect-help').click()
  await expect(page.getByTestId('tasks-github-connect-help-content')).toContainText(
    'Issues in other repositories are not included.'
  )
  await page.keyboard.press('Escape')
  await expect(banner.getByTestId('tasks-github-connect-button')).toBeEnabled()
  await shot(page, 'tasks-github-connect')
  await banner.getByTestId('tasks-github-connect-dismiss').click()
  await expect(banner).toHaveCount(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('tasks-page')).toBeVisible()
  await expect(page.getByTestId('tasks-github-connect')).toHaveCount(0)
})

test('pick and import: filter Unassigned, import two issues, they land in Backlog and leave the list', async ({
  page,
}) => {
  test.slow()
  await setup(page)
  const unassignedA = addIssue(1, { title: 'Unassigned crash' })
  const unassignedB = addIssue(2, { title: 'Unassigned typo', labels: [{ name: 'priority:low' }] })
  const assigned = addIssue(3, {
    title: 'Somebody has it',
    assignees: [{ id: ownerGithub.id, login: ownerGithub.login }],
  })

  await page.goto('/tasks/settings?tab=github', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('task-github-repos-import').click()
  await expect(page).toHaveURL(/\/tasks\/github\/import/)
  const picker = page.getByTestId('task-github-import')
  await expect(picker.getByTestId(`task-github-import-row-${assigned.number}`)).toBeVisible({ timeout: 90_000 })
  await picker.getByTestId('task-github-import-filter-unassigned').click()
  await expect(picker.getByTestId(`task-github-import-row-${assigned.number}`)).toHaveCount(0)
  await expect(picker.getByTestId(`task-github-import-row-${unassignedA.number}`)).toBeVisible()
  await picker.getByTestId(`task-github-import-pick-${unassignedA.number}`).check()
  await picker.getByTestId(`task-github-import-pick-${unassignedB.number}`).check()
  await expect(picker.getByTestId('task-github-import-count')).toHaveText('2 selected')
  await shot(page, '07c-import-picker')
  await picker.getByTestId('task-github-import-submit').click()
  await expect(picker.getByTestId(`task-github-import-row-${unassignedA.number}`)).toHaveCount(0)
  await expect(picker.getByTestId(`task-github-import-row-${unassignedB.number}`)).toHaveCount(0)

  const imported = await db
    .select({
      status: task.status,
      title: task.title,
      type: task.type,
      priority: task.priority,
      nodeId: taskGithubIssue.issueNodeId,
    })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(eq(task.projectId, projectId))
  expect(imported.map((item) => item.title).sort()).toEqual(['Unassigned crash', 'Unassigned typo'])
  expect(imported.every((item) => item.status === 'backlog')).toBe(true)
  // The repository's default type (bug, saved above), and the issue's own priority label.
  expect(imported.find((item) => item.title === 'Unassigned typo')).toMatchObject({ type: 'bug', priority: 'low' })

  // Listed again (All), they show as tasks with their keys.
  await picker.getByTestId('task-github-import-filter-all').click()
  await expect(picker.getByTestId(`task-github-import-status-${unassignedA.number}`)).toContainText('Already a task')

  // On the task page, a one-way repository says that changes made here stay in Veerify; two-way says nothing.
  const [linked] = await db
    .select({ number: task.number, key: taskProjectSettings.key })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .innerJoin(taskProjectSettings, eq(taskProjectSettings.projectId, task.projectId))
    .where(eq(taskGithubIssue.issueNodeId, unassignedA.node_id))
  const taskUrl = `/tasks/${linked!.key}-${linked!.number}?project=${projectId}`
  await page.goto(taskUrl, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-github-issue')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('task-github-one-way')).toHaveCount(0)
  await db
    .update(githubRepoConnection)
    .set({ syncDirection: 'from_github' })
    .where(eq(githubRepoConnection.id, connectionId))
  try {
    await page.goto(taskUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-github-one-way')).toHaveText(
      'One-way sync (GitHub → Veerify): changes here are not sent to GitHub.'
    )
  } finally {
    await db
      .update(githubRepoConnection)
      .set({ syncDirection: 'both' })
      .where(eq(githubRepoConnection.id, connectionId))
  }
})

test('select all picks the importable issues the filter shows, then imports them together', async ({ page }) => {
  test.slow()
  await setup(page)
  const first = addIssue(11, { title: 'Bulk crash one' })
  const second = addIssue(12, { title: 'Bulk crash two' })
  const taken = addIssue(13, {
    title: 'Bulk taken',
    assignees: [{ id: ownerGithub.id, login: ownerGithub.login }],
  })

  await page.goto(`/tasks/github/import?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const picker = page.getByTestId('task-github-import')
  await expect(picker.getByTestId(`task-github-import-row-${taken.number}`)).toBeVisible({ timeout: 90_000 })
  await picker.getByTestId('task-github-import-filter-unassigned').click()
  await expect(picker.getByTestId(`task-github-import-row-${taken.number}`)).toHaveCount(0)
  await expect(picker.getByTestId(`task-github-import-row-${first.number}`)).toBeVisible()

  // One picked: select-all is partial; ticking it picks the rest of what is shown (not the assigned issue).
  await picker.getByTestId(`task-github-import-pick-${first.number}`).check()
  await expect(picker.getByTestId('task-github-import-select-all')).toHaveJSProperty('indeterminate', true)
  await picker.getByTestId('task-github-import-select-all').check()
  await expect(picker.getByTestId(`task-github-import-pick-${second.number}`)).toBeChecked()
  const count = await picker.locator('[data-testid^="task-github-import-pick-"]:checked').count()
  await expect(picker.getByTestId('task-github-import-count')).toHaveText(`${count} selected`)
  await expect(picker.getByTestId('task-github-import-submit')).toHaveText(`Import ${count} to Backlog`)
  // Unticking clears it.
  await picker.getByTestId('task-github-import-select-all').uncheck()
  await expect(picker.getByTestId('task-github-import-count')).toHaveText('0 selected')
  await picker.getByTestId('task-github-import-select-all').check()
  await picker.getByTestId('task-github-import-submit').click()
  await expect(picker.getByTestId(`task-github-import-row-${first.number}`)).toHaveCount(0, { timeout: 30_000 })
  await expect(picker.getByTestId(`task-github-import-row-${second.number}`)).toHaveCount(0)
  const imported = await db
    .select({ title: task.title })
    .from(taskGithubIssue)
    .innerJoin(task, eq(task.id, taskGithubIssue.taskId))
    .where(eq(task.projectId, projectId))
  expect(imported.map((item) => item.title)).toEqual(expect.arrayContaining(['Bulk crash one', 'Bulk crash two']))
  expect(imported.map((item) => item.title)).not.toContain('Bulk taken')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('select all is a tap away and fits the screen', async ({ page }) => {
    test.slow()
    await setup(page)
    const issue = addIssue(21, { title: 'Phone bulk issue' })
    await page.goto(`/tasks/github/import?project=${projectId}`, { waitUntil: 'domcontentloaded' })
    const picker = page.getByTestId('task-github-import')
    await expect(picker.getByTestId(`task-github-import-row-${issue.number}`)).toBeVisible({ timeout: 90_000 })
    await picker.getByTestId('task-github-import-select-all').tap()
    await expect(picker.getByTestId(`task-github-import-pick-${issue.number}`)).toBeChecked()
    const row = await picker.getByTestId('task-github-import-select-all-row').boundingBox()
    expect((row?.x ?? 0) + (row?.width ?? 0)).toBeLessThanOrEqual(390)
    await picker.getByTestId('task-github-import-select-all').tap()
    await expect(picker.getByTestId('task-github-import-count')).toHaveText('0 selected')
  })
})
