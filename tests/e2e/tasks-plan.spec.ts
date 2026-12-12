import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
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
 * Stage 12I: Plan suggestions. An agent's proposal (sent through the API) shows in the panel opened from the Map bar;
 * ticked dependency suggestions are dashed arrows on the epic map, unticking hides one, Apply writes the ticked ones,
 * Dismiss closes the rest; the project ⋯ entry; on a phone the panel is a full-screen sheet. Plan with AI itself needs
 * a provider key, so the AI path is covered by the integration suite; here no workspace key answers with its sentence.
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'plan')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-plan-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Plan ${RUN}`, slug } })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${slug}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function post(request: APIRequestContext, path: string, data: Record<string, unknown> = {}) {
  const response = await request.post(`/api/tasks/projects/${projectId}${path}`, { data })
  expect(response.status(), await response.text()).toBeLessThan(300)
  return (await response.json()).data
}

type Ref = { id: string; key: string }
let board: Ref
let tasks: Record<string, Ref> = {}

async function propose(request: APIRequestContext) {
  const { proposal } = await post(request, '/plan-proposals', {
    summary: 'Order of the board work',
    changes: [
      {
        kind: 'add_dependency',
        task: tasks.layout!.key,
        needs: tasks.schematic!.key,
        reason: 'Layout follows the schematic',
      },
      { kind: 'add_dependency', task: tasks.order!.key, needs: tasks.layout!.key, reason: 'Parts follow the layout' },
      { kind: 'risk', task: tasks.order!.key, text: 'Nobody owns it', reason: 'Long lead time' },
      { kind: 'missing_tasks', epic: board.key, titles: ['Write the test plan'], reason: 'No test task yet' },
    ],
  })
  return proposal as { id: string; changes: { id: string; kind: string }[] }
}

test('an agent proposal shows from the Map bar, draws dashed arrows, and Apply writes the ticked ones', async ({
  page,
}) => {
  await login(page)
  board = await post(page.request, '/epics', { title: `Board ${RUN}` })
  tasks = {
    schematic: await post(page.request, '', { title: `Schematic ${RUN}`, epicId: board.id, status: 'todo' }),
    layout: await post(page.request, '', { title: `Layout ${RUN}`, epicId: board.id, status: 'todo' }),
    order: await post(page.request, '', { title: `Order parts ${RUN}`, epicId: board.id, status: 'todo' }),
  }
  const proposal = await propose(page.request)
  const [first, second, risk] = proposal.changes

  await page.goto(`/tasks?view=all&project=${projectId}&layout=map&mapEpic=${board.key}`, {
    waitUntil: 'domcontentloaded',
  })
  const map = page.getByTestId('task-map')
  await expect(map.getByTestId('task-map-tray')).toBeVisible({ timeout: PAGE_LOAD })
  await map.getByTestId('task-map-plan').click()
  await expect(page).toHaveURL(/plan=1/)
  const panel = page.getByTestId('task-plan-docked')
  await expect(panel.getByTestId('task-plan-source')).toContainText('Agent via MCP')
  await expect(panel.getByTestId('task-plan-summary')).toHaveText('Order of the board work')
  await expect(panel.getByTestId('task-plan-group-dependencies')).toContainText('Layout follows the schematic')
  await expect(panel.getByTestId('task-plan-count')).toHaveText('2 selected')

  // Both ticked suggestions are dashed arrows (the tasks leave the tray to show them).
  const proposed = map.getByTestId('task-map-edge-proposed')
  await expect(proposed).toHaveCount(2)
  await expect(map.locator(`[data-edge="${tasks.schematic!.id}>${tasks.layout!.id}"]`)).toHaveCount(1)

  // Untick the second: its arrow goes.
  await panel.getByTestId(`task-plan-tick-${second!.id}`).click()
  await expect(proposed).toHaveCount(1)
  await expect(panel.getByTestId('task-plan-count')).toHaveText('1 selected')

  await panel.getByTestId('task-plan-apply').click()
  await expect(page.getByText('Applied 1 change')).toBeVisible()
  // Applied: a solid arrow now, no proposal for it; the unticked one stays listed.
  await expect(map.getByTestId('task-map-edge-proposed')).toHaveCount(0)
  await expect(
    map.locator(`[data-testid="task-map-edge-open"][data-edge="${tasks.schematic!.id}>${tasks.layout!.id}"]`)
  ).toHaveCount(1)
  await expect(panel.getByTestId(`task-plan-change-${first!.id}`)).toHaveCount(0)
  await expect(panel.getByTestId(`task-plan-change-${second!.id}`)).toBeVisible()

  // A risk is dismissed on its own; Dismiss closes the rest.
  await panel.getByTestId(`task-plan-dismiss-${risk!.id}`).click()
  await expect(panel.getByTestId('task-plan-group-risks')).toHaveCount(0)
  await panel.getByTestId('task-plan-dismiss').click()
  // Nothing open is left; asking the AI without a workspace key is a calm empty state (no error, no Retry) that
  // says what Plan with AI does and, for a workspace owner, links to where the key is added.
  await expect(panel.getByTestId('task-plan-empty')).toBeVisible()
  await panel.getByTestId('task-plan-empty-ask').click()
  await expect(panel.getByTestId('task-plan-no-key')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(panel.getByTestId('task-plan-keys-link')).toBeVisible()
  await expect(panel.getByTestId('task-plan-error')).toHaveCount(0)
  await expect(panel.getByTestId('task-plan-retry')).toHaveCount(0)

  // A proposal sent elsewhere (an agent) shows up in the open panel through plan.changed (#289).
  const pushed = await propose(page.request)
  await expect(panel.getByTestId(`task-plan-change-${pushed.changes[0]!.id}`)).toBeVisible({ timeout: PAGE_LOAD })
  await expect(panel.getByTestId('task-plan-no-key')).toHaveCount(0)
  await panel.getByTestId('task-plan-dismiss').click()

  const layout = (await (await page.request.get(`/api/tasks/projects/${projectId}/${tasks.layout!.key}`)).json()).data
  expect(layout.needs.map((ref: Ref) => ref.key)).toEqual([tasks.schematic!.key])

  await panel.getByTestId('task-plan-close').click()
  await expect(page).not.toHaveURL(/plan=1/)
  await expect(panel).toHaveCount(0)
})

test('the project ⋯ menu opens Plan with AI on the map, and Show opens the epic', async ({ page }) => {
  await login(page)
  const proposal = await propose(page.request)
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list`, { waitUntil: 'domcontentloaded' })
  // The list loaded (and the page hydrated) before the menu is used.
  await expect(page.getByText(`Layout ${RUN}`).first()).toBeVisible({ timeout: PAGE_LOAD })
  await expect(async () => {
    await page.getByTestId('tasks-project-menu').click()
    await expect(page.getByTestId('tasks-project-plan')).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: PAGE_LOAD })
  await page.getByTestId('tasks-project-plan').click()
  await expect(page).toHaveURL(/layout=map/)
  const panel = page.getByTestId('task-plan-docked')
  const second = proposal.changes.find((change) => change.kind === 'add_dependency')!
  await expect(panel.getByTestId(`task-plan-change-${second.id}`)).toBeVisible({ timeout: PAGE_LOAD })
  await panel.getByTestId(`task-plan-show-${second.id}`).click()
  await expect(page).toHaveURL(new RegExp(`mapEpic=${board.key}`))
  await expect(page.getByTestId('task-map').getByTestId('task-map-edge-proposed')).toHaveCount(1)
  await expect(page.getByTestId('task-map-proposed-legend')).toBeVisible()

  // A missing task opens New task in that epic with its title.
  const missing = proposal.changes.find((change) => change.kind === 'missing_tasks')!
  await panel.getByTestId(`task-plan-missing-${missing.id}`).click()
  await expect(page.getByTestId('task-create-title')).toHaveValue('Write the test plan')
  await expect(page.getByTestId('task-create-epic')).toHaveValue(board.id)
  await page.keyboard.press('Escape')
  await panel.getByTestId('task-plan-dismiss').click()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the panel is a full-screen sheet; Show closes it onto the epic map', async ({ page }) => {
    await login(page)
    const proposal = await propose(page.request)
    await page.goto(`/tasks?view=all&project=${projectId}&layout=map&plan=1`, { waitUntil: 'domcontentloaded' })
    const sheet = page.getByTestId('task-plan-sheet')
    const second = proposal.changes.find((change) => change.kind === 'add_dependency')!
    await expect(sheet.getByTestId(`task-plan-change-${second.id}`)).toBeVisible({ timeout: PAGE_LOAD })
    const box = (await sheet.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(389)
    await sheet.getByTestId(`task-plan-show-${second.id}`).click()
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`mapEpic=${board.key}`))
    const map = page.getByTestId('task-map')
    await expect(map.getByTestId(`task-map-node-${tasks.layout!.key}`)).toBeVisible()
    // The suggestion stays drawn on the map; Plan with AI opens the list again.
    await expect(map.getByTestId('task-map-edge-proposed')).toHaveCount(1)
    await map.getByTestId('task-map-plan').click()
    await expect(page.getByTestId('task-plan-sheet').getByTestId(`task-plan-change-${second.id}`)).toBeVisible()
  })
})
