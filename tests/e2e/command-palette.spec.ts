import { expect, test, type Page } from '@playwright/test'
import { loginViaProgrammaticPage } from './helpers/auth'
import { deleteProjectViaApi, getActiveProjectViaApi } from './helpers/projects'

/**
 * Command palette (issue #125): the shortcut, keyboard use and focus, filtering, a create action, a "This page"
 * action, switching project, a switched-off tool's actions missing, and (phase 2) record search with "Create task".
 * Two projects: one with Tasks on, one with Tasks off. The tests share them and run serially.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

const RUN = Date.now()
const ON_SLUG = `e2e-palette-${RUN}`
const OFF_SLUG = `e2e-palette-off-${RUN}`
const OFF_NAME = `E2E Palette Off ${RUN}`

let onProjectId = ''
let offProjectId = ''

test.describe.configure({ mode: 'serial' })

async function login(page: Page, projectId = onProjectId) {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  if (projectId) {
    const response = await page.request.post('/api/projects/active', { data: { projectId } })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function createProject(page: Page, name: string, slug: string, settings: Record<string, boolean>) {
  const created = await page.request.post('/api/projects', { data: { tools: ['feedbackEnabled'], name, slug } })
  expect(created.status(), await created.text()).toBe(201)
  const id = (await created.json()).data.project.id as string
  const updated = await page.request.put(`/api/projects/${slug}`, { data: { settings } })
  expect(updated.ok(), await updated.text()).toBeTruthy()
  return id
}

function palette(page: Page) {
  return page.getByTestId('command-palette')
}

function item(page: Page, id: string) {
  return palette(page).getByTestId(`command-item-${id}`)
}

/** The sidebar and the palette are client-only: once the sidebar shows, the shortcut listener is there too. */
async function waitForApp(page: Page) {
  await expect(page.getByTestId('app-sidebar')).toBeVisible({ timeout: 30_000 })
}

async function openWithShortcut(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette(page)).toBeVisible()
  await expect(page.getByTestId('command-palette-input')).toBeFocused()
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    if (onProjectId) await deleteProjectViaApi(page.request, ON_SLUG).catch(() => undefined)
    if (offProjectId) await deleteProjectViaApi(page.request, OFF_SLUG).catch(() => undefined)
  } finally {
    await page.close()
  }
})

test('the shortcut opens and closes the palette and focus returns', async ({ page }) => {
  await login(page, '')
  offProjectId = await createProject(page, OFF_NAME, OFF_SLUG, { tasksEnabled: false })
  onProjectId = await createProject(page, `E2E Palette ${RUN}`, ON_SLUG, {
    tasksEnabled: true,
    changelogEnabled: true,
  })
  const activate = await page.request.post('/api/projects/active', { data: { projectId: onProjectId } })
  expect(activate.ok(), await activate.text()).toBeTruthy()

  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  // The first page of a fresh dev server can wait for Vite's dependency optimisation.
  const trigger = page.getByTestId('dashboard-header').getByTestId('command-palette-trigger')
  await expect(trigger).toBeVisible({ timeout: 90_000 })
  await expect(page.getByTestId('app-sidebar').getByRole('link', { name: 'Tasks', exact: true })).toBeVisible({
    timeout: 90_000,
  })

  await trigger.focus()
  await openWithShortcut(page)
  // Pressing it again closes it, and focus goes back to where it was.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette(page)).toBeHidden()
  await expect(trigger).toBeFocused()

  // Clicking the header field opens it too; Esc closes it.
  await trigger.click()
  await expect(page.getByTestId('command-palette-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(palette(page)).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('typing filters, arrows move and Enter runs', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)

  // Groups in the issue's order.
  const headings = palette(page).locator('[data-slot="command-group-heading"]')
  await expect(headings.first()).toHaveText('Create')
  await expect(headings).toContainText(['Create', 'Go to', 'Switch project'])
  await expect(item(page, 'tasks.new')).toBeVisible()

  await page.getByTestId('command-palette-input').fill('settings')
  await expect(item(page, 'tasks.new')).toHaveCount(0)
  await expect(item(page, 'goto:/tasks/settings')).toBeVisible()
  await expect(item(page, 'goto:/project/settings')).toBeVisible()

  // Arrows move the highlight, from the search field.
  const highlighted = palette(page).locator('[data-slot="command-item"][data-highlighted]')
  await page.keyboard.press('ArrowDown')
  await expect(highlighted).toHaveCount(1)
  const first = await highlighted.getAttribute('data-testid')
  await page.keyboard.press('ArrowDown')
  await expect(highlighted).not.toHaveAttribute('data-testid', first!)
  await page.keyboard.press('ArrowUp')
  await expect(highlighted).toHaveAttribute('data-testid', first!)
  await expect(page.getByTestId('command-palette-input')).toBeFocused()

  await page.getByTestId('command-palette-input').fill('tasks settings')
  await expect(palette(page).locator('[data-slot="command-item"]')).toHaveCount(1)
  await page.keyboard.press('ArrowDown')
  await expect(item(page, 'goto:/tasks/settings')).toHaveAttribute('data-highlighted', '')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/tasks\/settings/)
  await expect(palette(page)).toBeHidden()
})

test('New task opens the Tasks quick-create from any page', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill('new task')
  await item(page, 'tasks.new').click()

  // A cold dev server compiles the Tasks page first.
  await expect(page).toHaveURL(/\/tasks(\?|$)/, { timeout: 60_000 })
  const dialog = page.getByTestId('task-create-dialog')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('task-create-description')).toBeFocused()
  await expect(page).not.toHaveURL(/new=1/)
  await page.getByTestId('task-create-title').fill('Made from the palette')
  await page.getByTestId('task-create-submit').click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('tasks-page')).toContainText('Made from the palette', { timeout: 30_000 })

  // On the board the palette runs it in place and shows the page's N shortcut.
  await openWithShortcut(page)
  await expect(item(page, 'tasks.new').locator('kbd')).toHaveText('N')
  await item(page, 'tasks.new').click()
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('task-create-description')).toBeFocused()
  await page.keyboard.press('Escape')
})

test('a task page offers its own actions', async ({ page }) => {
  await login(page)
  const created = await page.request.post(`/api/tasks/projects/${onProjectId}`, { data: { title: 'Palette task' } })
  expect(created.status(), await created.text()).toBe(201)
  const task = (await created.json()).data as { key: string }

  await page.goto(`/tasks/${task.key}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-status')).toBeVisible({ timeout: 30_000 })
  await page.locator('body').click()
  await openWithShortcut(page)
  await expect(palette(page).locator('[data-slot="command-group-heading"]').first()).toHaveText('This page')
  await expect(item(page, 'page:task.delete')).toBeVisible()
  await item(page, 'page:task.done').click()
  await expect(page.getByTestId('task-status')).toHaveValue('done')

  await openWithShortcut(page)
  await expect(item(page, 'page:task.done')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('search finds a task by title and opens it; nothing found offers a new task with the text', async ({ page }) => {
  await login(page)
  const title = `Searchable palette task ${RUN}`
  const created = await page.request.post(`/api/tasks/projects/${onProjectId}`, { data: { title } })
  expect(created.status(), await created.text()).toBe(201)
  const task = (await created.json()).data as { id: string; key: string }

  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill(`palette task ${RUN}`)
  // A trailing space while the search waits on the debounce: the search still runs and its results still show.
  await page.getByTestId('command-palette-input').press('Space')
  const result = palette(page).getByTestId(`command-search-item-search:task:${task.id}`)
  await expect(result).toBeVisible({ timeout: 15_000 })
  await expect(palette(page).getByTestId('command-search-loading')).toHaveCount(0)
  await expect(result).toContainText(task.key)
  await expect(
    palette(page).getByTestId('command-search-group-tasks').locator('[data-slot="command-group-heading"]')
  ).toHaveText('Tasks')
  await result.click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.key}`), { timeout: 60_000 })

  // Closed with a query typed and reopened at once (still closing): the palette starts empty.
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill(`palette task ${RUN}`)
  await page.keyboard.press('ControlOrMeta+k')
  await openWithShortcut(page)
  await expect(page.getByTestId('command-palette-input')).toHaveValue('')
  await page.keyboard.press('Escape')

  // Nothing matches: "Create task" opens New task with what was typed as the description.
  await page.locator('body').click()
  await openWithShortcut(page)
  const text = `zz nothing like this ${RUN}`
  await page.getByTestId('command-palette-input').fill(text)
  const create = palette(page).getByTestId('command-search-create-task')
  await expect(create).toHaveText(`Create task “${text}”`, { timeout: 15_000 })
  await expect(palette(page).getByTestId('command-search-empty')).toHaveCount(0)
  // Keyboard: the offer is reached with the arrows and run with Enter, like any palette item.
  await page.getByTestId('command-palette-input').press('ArrowDown')
  await expect(create).toHaveAttribute('data-highlighted', '')
  await page.getByTestId('command-palette-input').press('Enter')
  await expect(page.getByTestId('task-create-dialog')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('task-create-description')).toHaveValue(text)
  await expect(page).not.toHaveURL(/text=/)
  await page.keyboard.press('Escape')

  // Quick add: a line with a date (or @person, #project, !priority) is added right away, with what was read shown.
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill(`zz quick add ${RUN} tomorrow`)
  const quick = palette(page).getByTestId('command-capture-add')
  await expect(quick).toContainText(`Add “Zz quick add ${RUN}”`, { timeout: 15_000 })
  await expect(quick.getByTestId('task-capture-preview-due')).toHaveText('Tomorrow')
  await expect(quick.getByTestId('task-capture-preview-destination')).toHaveText('Personal')
  await expect(palette(page).getByTestId('command-search-create-task')).toHaveCount(0)
  await quick.click()
  await expect(page.getByText(/Added ME-\d+ to Personal/)).toBeVisible({ timeout: 15_000 })
})

test('New changelog entry opens the editor, or the project picker in All projects', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill('changelog entry')
  await item(page, 'changelog.new').click()
  await expect(page.getByTestId('changelog-editor')).toBeVisible({ timeout: 60_000 })
  await expect(page).toHaveURL(/\/dashboard\/changelog\/new/)
  // The `?new=1` step is replaced: Back returns to where the palette was opened.
  await page.goBack()
  await expect(page).toHaveURL(/\/dashboard$/)

  const all = await page.request.post('/api/projects/active', { data: { scope: 'all' } })
  expect(all.ok(), await all.text()).toBeTruthy()
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)
  await page.getByTestId('command-palette-input').fill('changelog entry')
  await item(page, 'changelog.new').click()
  await expect(page.getByTestId('changelog-new-entry-projects')).toBeVisible({ timeout: 60_000 })
  await expect(page).toHaveURL(/\/dashboard\/changelog$/)
  await page.keyboard.press('Escape')
})

test('switching project from the palette, and a switched-off tool has no actions', async ({ page }) => {
  await login(page)
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  await page.locator('body').click()
  await openWithShortcut(page)
  // The switcher's shortcuts: All projects is Alt+0 (projects are numbered only up to nine).
  await expect(item(page, 'project:all').locator('kbd')).toHaveText(['Alt', '0'])
  await page.getByTestId('command-palette-input').fill(OFF_NAME)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(palette(page)).toBeHidden()
  await expect.poll(async () => (await getActiveProjectViaApi(page.request)).id, { timeout: 15_000 }).toBe(offProjectId)
  // The sidebar follows the switch. (Its "You → Tasks" link stays: Tasks is on in the other project.)
  await expect(page.getByTestId('app-sidebar')).toContainText(OFF_NAME, { timeout: 15_000 })

  await openWithShortcut(page)
  await expect(item(page, 'feedback.new')).toBeVisible()
  // Changelog is off in this project: none of its actions.
  await expect(item(page, 'changelog.new')).toHaveCount(0)
  await page.getByTestId('command-palette-input').fill('task')
  // Tasks is off here but on in another project: New task stays (it asks where the task goes) and personal tasks
  // stay; this project's own Tasks settings do not.
  await expect(item(page, 'tasks.new')).toBeVisible()
  await expect(item(page, 'tasks.new-personal')).toBeVisible()
  await expect(item(page, 'goto:/tasks/settings')).toHaveCount(0)
  await page.keyboard.press('Escape')
})
