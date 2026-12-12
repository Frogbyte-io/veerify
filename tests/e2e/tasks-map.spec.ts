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
 * Stage 12G: areas (defaults in Tasks settings), an epic's area inherited by its tasks ("from epic" in the panel),
 * Group by area, the project map (lanes, suggested order) and the epic map (arrows, the tray, drag onto a task to add a
 * dependency), on desktop and on a phone (the map scrolls sideways; no drag).
 */
const RUN = Date.now()

let owner: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'map')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const slug = `e2e-map-${RUN}`
    const created = await page.request.post('/api/projects', { data: { name: `E2E Map ${RUN}`, slug } })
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

type Area = { id: string; name: string }
let areas: Area[] = []
let board: { id: string; key: string }
let firmware: { id: string; key: string }
let tasks: Record<string, { id: string; key: string }> = {}

test('adds the default areas in Tasks settings and shows an epic area as "from epic" in the panel', async ({
  page,
}) => {
  await login(page)
  await page.goto(`/tasks/settings?project=${projectId}&tab=areas`, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('task-areas-defaults').click({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('task-areas-row-Hardware')).toBeVisible()
  await expect(page.getByTestId('task-areas-row-Ops')).toBeVisible()
  areas = (await (await page.request.get(`/api/tasks/projects/${projectId}/areas`)).json()).data
  const hw = areas.find((area) => area.name === 'Hardware')!
  const fw = areas.find((area) => area.name === 'Firmware')!

  board = await post(page.request, '/epics', { title: `Board ${RUN}`, areaId: hw.id })
  firmware = await post(page.request, '/epics', { title: `Bring-up ${RUN}`, areaId: fw.id })
  tasks = {
    schematic: await post(page.request, '', { title: `Schematic ${RUN}`, epicId: board.id, status: 'todo' }),
    layout: await post(page.request, '', { title: `Layout ${RUN}`, epicId: board.id, status: 'todo' }),
    boot: await post(page.request, '', { title: `Boot ${RUN}`, epicId: firmware.id, status: 'todo' }),
    loose: await post(page.request, '', { title: `Order parts ${RUN}`, epicId: board.id, status: 'todo' }),
  }
  // Boot (firmware) needs the layout (board): the project map suggests Board before Firmware.
  await post(page.request, `/${tasks.boot!.key}/dependencies`, { needs: tasks.layout!.id })
  await post(page.request, `/${tasks.layout!.key}/dependencies`, { needs: tasks.schematic!.id })

  await page.goto(
    `/tasks?view=all&project=${projectId}&layout=list&task=${tasks.schematic!.key}&taskProject=${projectId}`,
    { waitUntil: 'domcontentloaded' }
  )
  const panel = page.getByTestId('task-detail-panel')
  await expect(panel.getByTestId('task-detail-area')).toContainText('Hardware', { timeout: PAGE_LOAD })
  await expect(panel.getByTestId('task-detail-area-inherited')).toContainText('from epic')
  // Its own area overrides the epic's.
  await panel.getByTestId('task-detail-area').click()
  await page.getByTestId('task-detail-area-Software').click()
  await expect(panel.getByTestId('task-detail-area')).toContainText('Software')
  await expect(panel.getByTestId('task-detail-area-inherited')).toHaveCount(0)
  await panel.getByTestId('task-detail-area').click()
  await page.getByTestId('task-detail-area-inherit').click()
  await expect(panel.getByTestId('task-detail-area-inherited')).toBeVisible()
})

test('groups the list by area', async ({ page }) => {
  await login(page)
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&group=area`, { waitUntil: 'domcontentloaded' })
  const list = page.getByTestId('tasks-page')
  await expect(list.getByText('Hardware', { exact: true }).first()).toBeVisible({ timeout: PAGE_LOAD })
  await expect(list.getByText('Firmware', { exact: true }).first()).toBeVisible()
})

test('the project map shows epics in area lanes with the suggested order; an epic map links by dragging', async ({
  page,
}) => {
  await login(page)
  await page.goto(`/tasks?view=all&project=${projectId}&layout=map`, { waitUntil: 'domcontentloaded' })
  const map = page.getByTestId('task-map')
  await expect(map.getByTestId('task-map-lane-Hardware')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(map.getByTestId('task-map-lane-Firmware')).toBeVisible()
  await expect(map.locator(`[data-edge="${board.id}>${firmware.id}"]`)).toHaveCount(1)

  await map.getByTestId(`task-map-node-${board.key}`).click()
  await expect(map.getByTestId('task-map-title')).toHaveText(`Board ${RUN}`)
  await expect(page).toHaveURL(/mapEpic=/)
  // Schematic → Layout inside, Boot (another epic) linked from outside; Order parts has no link yet.
  await expect(map.locator(`[data-edge="${tasks.schematic!.id}>${tasks.layout!.id}"]`)).toHaveCount(1)
  await expect(map.getByTestId(`task-map-node-${tasks.boot!.key}`)).toBeVisible()
  const tray = map.getByTestId('task-map-tray')
  await expect(tray.getByTestId(`task-map-tray-${tasks.loose!.key}`)).toBeVisible()

  // Drag the tray's task onto Boot: Boot now needs it.
  const source = tray.getByTestId(`task-map-tray-${tasks.loose!.key}`)
  const target = map.getByTestId(`task-map-node-${tasks.boot!.key}`)
  const from = (await source.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + 10, { steps: 4 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByText(`${tasks.boot!.key} now needs ${tasks.loose!.key}`)).toBeVisible()
  await expect(map.locator(`[data-edge="${tasks.loose!.id}>${tasks.boot!.id}"]`)).toHaveCount(1)
  await expect(tray).toHaveCount(0)

  // A cycle is refused with the server's reason: drag Boot onto Schematic (Schematic would need Boot).
  const boot = (await map.getByTestId(`task-map-node-${tasks.boot!.key}`).boundingBox())!
  const schematic = (await map.getByTestId(`task-map-node-${tasks.schematic!.key}`).boundingBox())!
  await page.mouse.move(boot.x + boot.width / 2, boot.y + boot.height / 2)
  await page.mouse.down()
  await page.mouse.move(boot.x + boot.width / 2 - 20, boot.y + 10, { steps: 4 })
  await page.mouse.move(schematic.x + schematic.width / 2, schematic.y + schematic.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(page.locator('[data-sonner-toast][data-type="error"]')).toBeVisible()

  // A click opens the task panel; the breadcrumb goes back to the project map.
  await map.getByTestId(`task-map-node-${tasks.layout!.key}`).click()
  await expect(page).toHaveURL(new RegExp(`task=${tasks.layout!.key}`))
  await expect(page.getByTestId('task-detail-fields')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(/task=/)
  await map.getByTestId('task-map-up').click()
  await expect(map.getByTestId('task-map-lane-Hardware')).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the epic map scrolls sideways inside its box, not the page', async ({ page }) => {
    await login(page)
    await page.goto(`/tasks?view=all&project=${projectId}&layout=map&mapEpic=${board.key}`, {
      waitUntil: 'domcontentloaded',
    })
    const map = page.getByTestId('task-map')
    await expect(map.getByTestId(`task-map-node-${tasks.layout!.key}`)).toBeVisible({ timeout: PAGE_LOAD })
    const scroller = map.getByTestId('task-map-scroll')
    const sizes = await scroller.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    expect(sizes.scroll).toBeGreaterThan(sizes.client)
    // The page itself does not scroll sideways.
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(pageWidth).toBeLessThanOrEqual(392)
  })
})
