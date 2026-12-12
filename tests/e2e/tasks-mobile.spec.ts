import { expect, test, type APIRequestContext, type CDPSession, type Locator, type Page } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { task as taskTable } from '../../server/database/schema/tasks'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import {
  cleanupTasksTestUsers,
  createTasksTestUser,
  PAGE_LOAD,
  TEST_TIMEOUT,
  testUserOrganizationIds,
  type TasksTestUser,
  openProjectTasks,
} from './helpers/tasks-user'

/**
 * Stage 09B on the one Tasks page (Stage 11): the board, and on a phone (390 px, touch) swipe right (Done, with Undo)
 * and left (Assign), the long-press
 * action sheet and pull to refresh. Touches are real touch events sent through CDP. With `TASKS_SCREENSHOTS=<dir>`
 * the phone tests also save screenshots there.
 */
const RUN = Date.now()
const SLUG = `e2e-mobile-${RUN}`
const SHOTS = process.env.TASKS_SCREENSHOTS || ''

let projectId = ''
let owner: TasksTestUser

type Task = { id: string; key: string; status: string; priority: string; projectId: string | null }

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'mobile')
})

test.afterAll(async () => {
  if (!owner) return
  await cleanupTasksTestUsers({ organizationIds: await testUserOrganizationIds(owner.userId), userIds: [owner.userId] })
})

async function login(page: Page) {
  try {
    await loginViaProgrammaticPage(page, owner)
  } catch (error) {
    if (!String(error).includes('(429)')) throw error
    await page.waitForTimeout(11_000)
    await loginViaProgrammaticPage(page, owner)
  }
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E Mobile ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const response = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createTask(request: APIRequestContext, data: Record<string, unknown>, space = projectId) {
  const response = await request.post(`/api/tasks/projects/${space}`, { data })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as Task
}

async function stored(request: APIRequestContext, task: Task): Promise<Task | null> {
  const space = task.projectId ?? 'personal'
  const response = await request.get(`/api/tasks/projects/${space}/${task.id}`, { maxRetries: 1 })
  if (response.status() === 404) return null
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data as Task
}

async function undo(page: Page, text: string | RegExp) {
  await page.locator('[data-sonner-toast]', { hasText: text }).getByRole('button', { name: 'Undo' }).click()
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** A one-finger touch through CDP: down at `from`, moved in steps by (dx, dy), optionally held, then lifted. */
async function touch(
  client: CDPSession,
  from: { x: number; y: number },
  move: { dx: number; dy: number; steps?: number; holdMs?: number; beforeEnd?: () => Promise<void> }
) {
  const point = (x: number, y: number) => [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }]
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from.x, from.y) })
  if (move.holdMs) await new Promise((resolve) => setTimeout(resolve, move.holdMs))
  const steps = move.steps ?? 12
  for (let i = 1; i <= steps && (move.dx || move.dy); i++) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: point(from.x + (move.dx * i) / steps, from.y + (move.dy * i) / steps),
    })
    await new Promise((resolve) => setTimeout(resolve, 16))
  }
  if (move.beforeEnd) await move.beforeEnd()
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function centerOf(locator: Locator) {
  // Mid-screen, clear of the phone's top bar and tab bar; scroll snapping (the board) may still move it, so wait
  // until two readings agree.
  await locator.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  let box = (await locator.boundingBox())!
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const next = (await locator.boundingBox())!
    if (next.x === box.x && next.y === box.y) break
    box = next
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width, left: box.x }
}

test('My tasks board: drag a card to another column; each card names its project', async ({ page }) => {
  test.slow()
  await login(page)
  const task = await createTask(page.request, { title: `Board me ${RUN}`, status: 'todo' }, 'personal')
  await page.goto('/tasks?view=my&layout=board', { waitUntil: 'domcontentloaded' })
  const card = page.getByTestId('task-cross-column-todo').getByTestId(`task-card-${task.key}`)
  await expect(card).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId(`task-card-project-${task.key}`)).toHaveText('Personal')

  // In progress is on screen at 1280 px; Done would need scrolling the board.
  const target = page.getByTestId('task-cross-column-in_progress').locator('div[data-status="in_progress"]')
  const from = await card.boundingBox()
  const to = await target.boundingBox()
  await page.mouse.move(from!.x + from!.width / 2, from!.y + 20)
  await page.mouse.down()
  for (let i = 1; i <= 15; i++) {
    await page.mouse.move(
      from!.x + from!.width / 2 + ((to!.x + to!.width / 2 - from!.x - from!.width / 2) * i) / 15,
      from!.y + 20 + ((to!.y + 40 - from!.y - 20) * i) / 15
    )
  }
  const moved = page.waitForResponse((r) => r.url().includes(`/${task.id}/move`))
  await page.mouse.up()
  expect((await moved).ok()).toBeTruthy()
  await expect(page.getByTestId('task-cross-column-in_progress').getByTestId(`task-card-${task.key}`)).toBeVisible()
  expect((await stored(page.request, task))?.status).toBe('in_progress')

  // A saved view keeps the board.
  const view = await page.request.post('/api/tasks/views', {
    data: { name: `Board ${RUN}`, config: { layout: 'board', filters: { assignee: 'mine' } } },
  })
  expect(view.status(), await view.text()).toBe(201)
  const viewId = (await view.json()).data.id as string
  await page.goto(`/tasks?view=${viewId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
  await expect(page.getByTestId('tasks-layout-board')).toHaveAttribute('aria-pressed', 'true')
})

test('desktop list rows open the action sheet from Actions and from a right-click', async ({ page }) => {
  await login(page)
  const task = await createTask(page.request, { title: `Desktop sheet ${RUN}`, status: 'todo' })
  await openProjectTasks(page, projectId, { layout: 'list' })
  const row = page.getByTestId(`task-row-${task.key}`)
  await expect(row).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId(`task-actions-${task.key}`).focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByTestId('task-actions-sheet')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  // A right-click away from the title (the title keeps the browser's link menu).
  await row.locator('span.font-mono').filter({ hasText: task.key }).first().click({ button: 'right' })
  await expect(sheet).toBeVisible()
  await sheet.getByTestId('task-actions-priority-low').click()
  await expect.poll(async () => (await stored(page.request, task))?.priority).toBe('low')
})

test('All tasks board leaves out Done tasks past retention; the list with any status keeps them', async ({ page }) => {
  await login(page)
  const old = await createTask(page.request, { title: `Done long ago ${RUN}`, status: 'done' })
  await db
    .update(taskTable)
    .set({ completedAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) })
    .where(eq(taskTable.id, old.id))

  await page.goto('/tasks?view=all&status=&layout=list', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId(`task-row-${old.key}`)).toBeVisible({ timeout: PAGE_LOAD })
  const reread = page.waitForResponse((r) => r.url().includes('/api/tasks/list') && r.url().includes('board=1'))
  await page.getByTestId('tasks-layout-board').click()
  await reread
  await expect(page.getByTestId('task-cross-board')).toBeVisible()
  await expect(page.getByTestId(`task-card-${old.key}`)).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('swipe right marks done with Undo; a full swipe left asks to assign (Stage 11)', async ({ page }) => {
    test.slow()
    await login(page)
    const right = await createTask(page.request, { title: `Swipe right ${RUN}`, status: 'todo' }, 'personal')
    const left = await createTask(page.request, { title: `Swipe left ${RUN}`, status: 'todo' }, 'personal')
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    const rightRow = page.getByTestId(`task-row-${right.key}`)
    await expect(rightRow).toBeVisible({ timeout: PAGE_LOAD })
    await shot(page, '01-list-with-checkboxes')
    const client = await page.context().newCDPSession(page)

    let box = await centerOf(rightRow)
    await touch(
      client,
      { x: box.left + 100, y: box.y },
      { dx: 200, dy: 4, beforeEnd: () => shot(page, '02-swipe-right') }
    )
    await expect.poll(async () => (await stored(page.request, right))?.status).toBe('done')
    await undo(page, 'marked done')
    await expect.poll(async () => (await stored(page.request, right))?.status).toBe('todo')

    const leftRow = page.getByTestId(`task-row-${left.key}`)
    box = await centerOf(leftRow)
    await touch(
      client,
      { x: box.left + box.width - 20, y: box.y },
      { dx: -box.width * 0.8, dy: 3, beforeEnd: () => shot(page, '03-swipe-left') }
    )
    // Assign: the sheet opens on the people only (a personal task says to move it first). Nothing is deleted.
    const sheet = page.getByTestId('task-actions-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByTestId('task-actions-assign-personal')).toBeVisible()
    await expect(sheet.getByTestId('task-actions-status-done')).toHaveCount(0)
    await expect(sheet.getByTestId('task-actions-delete')).toHaveCount(0)
    // More actions shows the rest.
    await sheet.getByTestId('task-actions-more').click()
    await expect(sheet.getByTestId('task-actions-status-done')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')
    await expect(leftRow).toBeVisible()
    expect((await stored(page.request, left))?.status).toBe('todo')

    // Swiping right on a Done row keeps it Done (reopening is the checkbox's job).
    await page.request.patch(`/api/tasks/projects/personal/${right.id}`, { data: { status: 'done' } })
    // My tasks shows open tasks: look at every status.
    await page.goto('/tasks?view=my&status=', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`task-row-${right.key}`)).toBeVisible({ timeout: PAGE_LOAD })
    box = await centerOf(page.getByTestId(`task-row-${right.key}`))
    await touch(client, { x: box.left + 100, y: box.y }, { dx: 200, dy: 4 })
    await page.waitForTimeout(500)
    expect((await stored(page.request, right))?.status).toBe('done')

    // Two fingers: a left swipe that a second finger joins, then lifts, commits nothing.
    const multi = page.getByTestId(`task-row-${left.key}`)
    box = await centerOf(multi)
    const at = (x: number, id: number) => ({ x, y: box.y, id, radiusX: 4, radiusY: 4, force: 1 })
    const start = box.left + box.width - 20
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(start, 1)] })
    for (let i = 1; i <= 10; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [at(start - (box.width * 0.8 * i) / 10, 1)],
      })
    }
    const end = start - box.width * 0.8
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(end, 1), at(60, 2)] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(end, 1)] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(500)
    expect((await stored(page.request, left))?.status).toBe('todo')
    await expect(multi).toBeVisible()
    await expect(page.getByTestId('task-actions-sheet')).toHaveCount(0)

    // A second finger somewhere else (the header) also cancels a delete swipe, even if it never touches the row.
    box = await centerOf(multi)
    const header = (await page.getByTestId('tasks-header').boundingBox())!
    const s2 = box.left + box.width - 20
    const at2 = (x: number, y: number, id: number) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at2(s2, box.y, 1)] })
    for (let i = 1; i <= 10; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [at2(s2 - (box.width * 0.8 * i) / 10, box.y, 1)],
      })
    }
    const e2 = s2 - box.width * 0.8
    const elsewhere = at2(header.x + 40, header.y + header.height / 2, 2)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at2(e2, box.y, 1), elsewhere] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at2(e2, box.y, 1)] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(500)
    expect((await stored(page.request, left))?.status).toBe('todo')
    await expect(multi).toBeVisible()

    // A vertical drag over a row scrolls; it never marks anything done.
    box = await centerOf(page.getByTestId(`task-row-${left.key}`))
    await touch(client, { x: box.x, y: box.y }, { dx: 12, dy: -60 })
    await page.waitForTimeout(300)
    expect((await stored(page.request, left))?.status).toBe('todo')
  })

  test('a long press opens the action sheet; priority and due date change from it', async ({ page }) => {
    await login(page)
    // Personal: the first group, well clear of the tab bar.
    const task = await createTask(page.request, { title: `Long press ${RUN}`, status: 'todo' }, 'personal')
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    const row = page.getByTestId(`task-row-${task.key}`)
    await expect(row).toBeVisible({ timeout: PAGE_LOAD })
    const client = await page.context().newCDPSession(page)
    const box = await centerOf(row)
    await touch(client, { x: box.left + 120, y: box.y }, { dx: 0, dy: 0, holdMs: 800 })
    const sheet = page.getByTestId('task-actions-sheet')
    await expect(sheet).toBeVisible()
    await expect(page).toHaveURL(/\/tasks(\?|$)/)
    await shot(page, '04-long-press-sheet')
    await sheet.getByTestId('task-actions-priority-high').click()
    await expect.poll(async () => (await stored(page.request, task))?.priority).toBe('high')

    await expect(sheet).toBeHidden()
    // The sheet's overlay fades out after its content; a touch before that lands on it.
    await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
    // The modal also blocks pointer events on the body until it has fully closed.
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')
    await page.waitForTimeout(300)
    const again = await centerOf(row)
    await touch(client, { x: again.left + 120, y: again.y }, { dx: 0, dy: 0, holdMs: 800 })
    await page.getByTestId('task-actions-sheet').getByTestId('task-actions-due-tomorrow').click()
    await expect
      .poll(async () => (await stored(page.request, task)) as unknown as { dueDate: string | null })
      .toMatchObject({ dueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
  })

  test('select mode shows the bulk bar; the board works at phone width', async ({ page }) => {
    await login(page)
    const a = await createTask(page.request, { title: `Bulk phone A ${RUN}`, status: 'todo' }, 'personal')
    await createTask(page.request, { title: `Bulk phone B ${RUN}`, status: 'todo' }, 'personal')
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`task-row-${a.key}`)).toBeVisible({ timeout: PAGE_LOAD })
    await page.getByTestId('tasks-select').click()
    await page.getByTestId(`task-select-${a.key}`).click()
    await expect(page.getByTestId('task-bulk-bar')).toBeVisible()
    await shot(page, '05-bulk-bar')
    await page.getByTestId('task-bulk-clear').click()

    await page.goto('/tasks?view=my&layout=board', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('task-cross-board')).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId(`task-card-${a.key}`)).toBeVisible()
    await shot(page, '06-my-tasks-board')
  })

  test('the list is compact: a one-line row is at most 62 px, rows are full-bleed, filters scroll sideways', async ({
    page,
  }) => {
    await login(page)
    const titles = [
      'Fix the flaky upload retry when the connection drops halfway through a large attachment',
      'Invoice export',
      'Update onboarding copy',
      'Dark mode contrast on the roadmap page needs another pass',
      'Rotate API keys',
    ]
    const created = []
    for (const [index, title] of titles.entries()) {
      created.push(
        await createTask(page.request, {
          title: `${title} ${RUN}`,
          status: index === 1 ? 'in_progress' : 'todo',
          priority: ['high', 'none', 'urgent', 'low', 'none'][index],
          ...(index % 2 === 0 ? { dueDate: '2026-12-24' } : {}),
        })
      )
    }
    await page.goto('/tasks?view=my&assignee=&group=status', { waitUntil: 'domcontentloaded' })
    const short = page.getByTestId(`task-row-${created[4]!.key}`)
    await expect(short).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('tasks-header')).toBeVisible()
    const row = (await short.boundingBox())!
    expect(row.height).toBeLessThanOrEqual(62)
    // Full-bleed: the row spans the screen edge to edge.
    expect(row.x).toBeLessThanOrEqual(1)
    expect(row.width).toBeGreaterThanOrEqual(388)
    // The filter chips stay on one line and scroll sideways instead of wrapping.
    const filters = page.getByTestId('tasks-filters')
    const sizes = await filters.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
      height: element.clientHeight,
    }))
    expect(sizes.scroll).toBeGreaterThan(sizes.client)
    expect(sizes.height).toBeLessThanOrEqual(44)
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot(page, '07-compact-list')
  })

  test('a long press on a board card opens the sheet without opening or moving it; a drag does not', async ({
    page,
  }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Card press ${RUN}`, status: 'todo' }, 'personal')
    await page.goto('/tasks?view=my&layout=board', { waitUntil: 'domcontentloaded' })
    const card = page.getByTestId(`task-card-${task.key}`)
    await expect(card).toBeVisible({ timeout: PAGE_LOAD })
    const moves: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/move')) moves.push(request.url())
    })
    const client = await page.context().newCDPSession(page)
    let box = await centerOf(card)
    await touch(client, { x: box.x, y: box.y + 10 }, { dx: 0, dy: 0, holdMs: 800 })
    const sheet = page.getByTestId('task-actions-sheet')
    await expect(sheet).toBeVisible()
    await expect(page).toHaveURL(/\/tasks(\?|$)/)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')

    // Held past the board's drag delay, then moved a little (within the long press's 8 px slop) just before the
    // long press would fire: that starts a drag, which ends the press: no sheet.
    box = await centerOf(card)
    await page.evaluate(() => {
      const flags = window as unknown as { dragStarted: boolean }
      flags.dragStarted = false
      window.addEventListener('veerify:task-drag-start', () => (flags.dragStarted = true))
    })
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x, y: box.y + 10, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
    })
    // Just before the long press would fire: the board's own drag start comes a tick later, after the press timer.
    await page.waitForTimeout(420)
    for (let i = 1; i <= 3; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: box.x + i * 2, y: box.y + 10, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
      })
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(500)
    const dragStarted = await page.evaluate(() => (window as unknown as { dragStarted: boolean }).dragStarted)
    expect(dragStarted).toBe(true)
    await expect(sheet).toHaveCount(0)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)

    // A finger that drifts a few pixels before the drag delay (the board gives up its drag) and a little again after
    // it, staying within the 8 px slop, is still a long press: the sheet opens.
    box = await centerOf(card)
    const point = (dx: number) => [{ x: box.x + dx, y: box.y + 10, id: 1, radiusX: 4, radiusY: 4, force: 1 }]
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) })
    await page.waitForTimeout(80)
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(3) })
    await page.waitForTimeout(220)
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(5) })
    await expect(sheet).toBeVisible()
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    expect(moves).toEqual([])
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCount(0)
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')

    // A touch that moves right away scrolls the board: no sheet.
    box = await centerOf(card)
    await touch(client, { x: box.x, y: box.y + 10 }, { dx: -120, dy: 0, steps: 6 })
    await page.waitForTimeout(700)
    await expect(sheet).toHaveCount(0)
    expect(moves).toEqual([])
    expect((await stored(page.request, task))?.status).toBe('todo')
  })

  test('a short swipe springs back without opening anything; a sideways slip in select mode selects', async ({
    page,
  }) => {
    await login(page)
    const task = await createTask(page.request, { title: `Open row ${RUN}`, status: 'todo' }, 'personal')
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    const row = page.getByTestId(`task-row-${task.key}`)
    await expect(row).toBeVisible({ timeout: PAGE_LOAD })
    const client = await page.context().newCDPSession(page)
    // A short left swipe springs back: no sheet, the row closes and the list stays.
    let box = await centerOf(row)
    await touch(client, { x: box.left + box.width - 40, y: box.y }, { dx: -80, dy: 2 })
    await expect(row.getByTestId('task-swipe-actions')).toHaveCount(0)
    await expect(page.getByTestId('task-actions-sheet')).toHaveCount(0)
    await page.waitForTimeout(300)
    await expect(page).toHaveURL(/\/tasks(\?|$)/)
    expect(await stored(page.request, task)).not.toBeNull()

    await page.getByTestId('tasks-select').click()
    box = await centerOf(row)
    await touch(client, { x: box.left + 120, y: box.y }, { dx: 24, dy: 1, steps: 4 })
    await expect(page.getByTestId('task-bulk-count')).toHaveText('1 selected')
  })

  test('pull to refresh re-reads the list', async ({ page }) => {
    await login(page)
    await page.goto('/tasks', { waitUntil: 'domcontentloaded' })
    const pull = page.getByTestId('task-pull-refresh')
    await expect(pull).toBeVisible({ timeout: PAGE_LOAD })
    await expect(page.getByTestId('task-groups').or(page.getByTestId('tasks-empty')).first()).toBeVisible()
    const client = await page.context().newCDPSession(page)
    const box = (await pull.boundingBox())!
    const reread = page.waitForRequest((r) => r.url().includes('/api/tasks/list') && r.method() === 'GET')
    await touch(client, { x: box.x + box.width / 2, y: box.y + 20 }, { dx: 0, dy: 220, steps: 20 })
    await reread
  })
})
