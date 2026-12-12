import { expect, test, type Page } from '@playwright/test'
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
 * Images in task descriptions (#189): picked or pasted in the task page's editor, stored, shown inline on the page and
 * in the detail panel, and served only to people who can open the task.
 */
const RUN = Date.now()
const SLUG = `e2e-images-${RUN}`
// A 2×2 red PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg=='

let owner: TasksTestUser
let stranger: TasksTestUser
let projectId = ''

test.describe.configure({ mode: 'serial', timeout: TEST_TIMEOUT })

test.beforeAll(async ({ browser }) => {
  owner = await createTasksTestUser(browser, 'images')
  stranger = await createTasksTestUser(browser, 'imagesout')
})

test.afterAll(async () => {
  const people = [owner, stranger].filter(Boolean)
  const orgs = (await Promise.all(people.map((who) => testUserOrganizationIds(who.userId)))).flat()
  await cleanupTasksTestUsers({ organizationIds: [...new Set(orgs)], userIds: people.map((who) => who.userId) })
})

async function login(page: Page) {
  await loginViaProgrammaticPage(page, owner)
  if (!projectId) {
    const created = await page.request.post('/api/projects', {
      data: { tools: ['feedbackEnabled'], name: `E2E Images ${RUN}`, slug: SLUG },
    })
    expect(created.status(), await created.text()).toBe(201)
    projectId = (await created.json()).data.project.id as string
    const on = await page.request.put(`/api/projects/${SLUG}`, { data: { settings: { tasksEnabled: true } } })
    expect(on.ok(), await on.text()).toBeTruthy()
  }
  const active = await page.request.post('/api/projects/active', { data: { projectId } })
  expect(active.ok(), await active.text()).toBeTruthy()
}

async function createTask(page: Page, title: string) {
  const response = await page.request.post(`/api/tasks/projects/${projectId}`, { data: { title } })
  expect(response.status(), await response.text()).toBe(201)
  return (await response.json()).data as { id: string; key: string }
}

async function storedDescription(page: Page, id: string) {
  const response = await page.request.get(`/api/tasks/projects/${projectId}/${id}`)
  return ((await response.json()).data?.description as string) || ''
}

const imageIdIn = (text: string) => text.match(/\/api\/tasks\/images\/([A-Za-z0-9-]+)\)/)?.[1] || ''

test('Add image uploads, inserts and shows the image; only people who can open the task get it', async ({
  page,
  browser,
}) => {
  await login(page)
  const task = await createTask(page, `Picture ${RUN}`)
  await page.goto(`/tasks/${task.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('task-description')).toBeVisible({ timeout: PAGE_LOAD })
  await page.getByTestId('task-description').fill(`Look at this ${RUN}`)
  await page.getByTestId('task-description-image-input').setInputFiles({
    name: 'screen.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_BASE64, 'base64'),
  })
  await expect.poll(async () => imageIdIn(await storedDescription(page, task.id)), { timeout: PAGE_LOAD }).not.toBe('')
  const description = await storedDescription(page, task.id)
  expect(description).toContain(`Look at this ${RUN}`)
  const imageId = imageIdIn(description)
  const preview = page.getByTestId('task-description-preview')
  await expect(preview.getByTestId(`task-image-${imageId}`).locator('img')).toBeVisible()
  await expect.poll(() => preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2)

  const own = await page.request.get(`/api/tasks/images/${imageId}`)
  expect(own.status()).toBe(200)
  expect(own.headers()['content-type']).toBe('image/png')
  const other = await browser.newPage()
  try {
    await loginViaProgrammaticPage(other, stranger)
    expect((await other.request.get(`/api/tasks/images/${imageId}`)).status()).toBe(404)
  } finally {
    await other.close()
  }

  // The detail panel shows it inline too.
  await page.goto(`/tasks?view=all&project=${projectId}&layout=list&task=${task.key}&taskProject=${projectId}`, {
    waitUntil: 'domcontentloaded',
  })
  await expect(
    page.getByTestId('task-detail-description').getByTestId(`task-image-${imageId}`).locator('img')
  ).toBeVisible({ timeout: PAGE_LOAD })
})

test('a pasted image goes in at the caret; other files are refused', async ({ page }) => {
  await login(page)
  const task = await createTask(page, `Paste ${RUN}`)
  await page.goto(`/tasks/${task.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const editor = page.getByTestId('task-description')
  await expect(editor).toBeVisible({ timeout: PAGE_LOAD })
  await editor.fill('First line\nLast line')
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(10, 10))
  await editor.evaluate(async (el: HTMLTextAreaElement, base64: string) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, PNG_BASE64)
  await expect.poll(async () => imageIdIn(await storedDescription(page, task.id)), { timeout: PAGE_LOAD }).not.toBe('')
  const lines = (await storedDescription(page, task.id)).split('\n')
  expect(lines[0]).toBe('First line')
  expect(lines[1]).toMatch(/^!\[image\.png\]\(\/api\/tasks\/images\/[A-Za-z0-9-]+\)$/)
  expect(lines[2]).toBe('Last line')

  await page.getByTestId('task-description-image-input').setInputFiles({
    name: 'notes.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  })
  await expect(page.getByText(/Only PNG, JPEG, WebP and GIF images/).first()).toBeVisible()
})

test('text typed while an image uploads is kept; the image takes its placeholder', async ({ page }) => {
  await login(page)
  const task = await createTask(page, `Slow upload ${RUN}`)
  await page.goto(`/tasks/${task.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
  const editor = page.getByTestId('task-description')
  await expect(editor).toBeVisible({ timeout: PAGE_LOAD })
  await editor.fill('Start')
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/tasks/projects/${projectId}/${task.id}/images**`, async (route) => {
    await held
    await route.continue()
  })
  await page.getByTestId('task-description-image-input').setInputFiles({
    name: 'slow.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_BASE64, 'base64'),
  })
  await expect(editor).toHaveValue(/Uploading slow\.png/)
  await editor.press('End')
  await editor.pressSequentially(' typed meanwhile')
  release()
  await expect.poll(async () => imageIdIn(await storedDescription(page, task.id)), { timeout: PAGE_LOAD }).not.toBe('')
  const stored = await storedDescription(page, task.id)
  expect(stored).toContain('typed meanwhile')
  expect(stored).not.toContain('Uploading')
  await page.unroute(`**/api/tasks/projects/${projectId}/${task.id}/images**`)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('Add image works from the phone layout', async ({ page }) => {
    await login(page)
    const task = await createTask(page, `Phone picture ${RUN}`)
    await page.goto(`/tasks/${task.key}?project=${projectId}`, { waitUntil: 'domcontentloaded' })
    const button = page.getByTestId('task-description-add-image')
    await expect(button).toBeVisible({ timeout: PAGE_LOAD })
    const chooser = page.waitForEvent('filechooser')
    await button.tap()
    await (
      await chooser
    ).setFiles({ name: 'phone.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BASE64, 'base64') })
    await expect
      .poll(async () => imageIdIn(await storedDescription(page, task.id)), { timeout: PAGE_LOAD })
      .not.toBe('')
    const imageId = imageIdIn(await storedDescription(page, task.id))
    const img = page.getByTestId(`task-image-${imageId}`).locator('img')
    await expect(img).toBeVisible()
    const box = await img.boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
  })
})
