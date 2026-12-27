import { expect, test } from '@playwright/test'
import { projectMailAddress } from '../../server/database/schema/support'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'
import { deleteProjectViaApi } from './helpers/projects'

/**
 * Orders: mark ordered with a tracking link, parcels in the item pane, received by hand, and the tracking settings.
 * No tracking key is set, so nothing reaches a provider. Set ORDERS_E2E_SHOTS to a directory for screenshots.
 */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const SHOTS = process.env.ORDERS_E2E_SHOTS || ''
const SLUG = `e2e-parcels-${Date.now()}`

test.setTimeout(120_000)

test('parcels: tracking link at Mark ordered, second parcel, received when all are', async ({ page }) => {
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['ordersEnabled', 'supportEnabled'], name: SLUG, slug: SLUG },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  try {
    await page.request.post('/api/projects/active', { data: { projectId } })
    const itemIds: string[] = []
    for (const name of ['Dot matrix panel', 'Cable set']) {
      const response = await page.request.post(`/api/orders/projects/${projectId}/items`, {
        data: { name, url: `https://www.elecrow.com/${name.replaceAll(' ', '-')}.html`, fetchDetails: false },
      })
      expect(response.ok(), await response.text()).toBeTruthy()
      itemIds.push((await response.json()).data.item.id as string)
    }

    await page.goto('/orders', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId(`orders-row-${itemIds[0]}`)).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('orders-select-all').click()
    await page.getByTestId('orders-mark-ordered').click()
    await page.getByTestId('orders-order-number').fill('EL-1001')
    await page.getByTestId('orders-order-tracking').fill('https://sporing.posten.no/sporing/370712345678901234?lang=no')
    await page.getByTestId('orders-mark-ordered-confirm').click()
    await expect(page.getByTestId('orders-mark-ordered-dialog')).toBeHidden()

    // The link a notification opens
    await page.goto(`/orders?item=${itemIds[0]}`, { waitUntil: 'domcontentloaded' })
    const pane = page.getByTestId('order-item-pane')
    await expect(pane.getByTestId('order-parcel')).toHaveCount(1, { timeout: 30_000 })
    await expect(pane.getByTestId('order-parcel-link')).toHaveAttribute(
      'href',
      'https://sporing.posten.no/sporing/370712345678901234'
    )
    await expect(pane.getByTestId('order-parcel-link')).toContainText('Posten / Bring')

    await pane.getByTestId('order-parcel-input').fill('not a number')
    await pane.getByTestId('order-parcel-add').click()
    await expect(page.getByText("That is not a tracking number or a carrier's tracking link")).toBeVisible()
    await pane.getByTestId('order-parcel-input').fill('1Z 999 AA1 0123 4567 84')
    await pane.getByTestId('order-parcel-add').click()
    await expect(pane.getByTestId('order-parcel')).toHaveCount(2)

    // The second parcel brings only the panel
    await pane.getByTestId('order-parcel-menu').nth(1).click()
    await page.getByRole('menuitemcheckbox', { name: 'Cable set' }).click()
    await expect(pane.getByTestId('order-parcel').nth(1)).toContainText('Dot matrix panel')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/orders-parcel-menu.png` })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // A wrong carrier can be changed
    await pane.getByTestId('order-parcel-menu').nth(1).click()
    await page.getByTestId('order-parcel-change-carrier').click()
    await pane.getByTestId('order-parcel-carrier').click()
    await page.getByRole('option', { name: 'DHL' }).click()
    await expect(pane.getByTestId('order-parcel-link').nth(1)).toContainText('DHL')

    await pane.getByTestId('order-pane-number').fill('EL-2002')
    await pane.getByTestId('order-pane-number').blur()
    await expect(page.getByTestId(`orders-row-${itemIds[1]}`)).toContainText('EL-2002')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/orders-parcels.png` })

    const statuses = async () => {
      const { data } = await (await page.request.get('/api/orders/items')).json()
      return itemIds.map((id) => data.items.find((item: { id: string }) => item.id === id).status)
    }
    await pane.getByTestId('order-parcel-menu').first().click()
    await page.getByTestId('order-parcel-delivered').click()
    await expect.poll(statuses).toEqual(['ordered', 'received'])
    await pane.getByTestId('order-parcel-menu').nth(1).click()
    await page.getByTestId('order-parcel-delivered').click()
    await expect.poll(statuses).toEqual(['received', 'received'])

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/orders?item=${itemIds[0]}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('order-parcel')).toHaveCount(2, { timeout: 30_000 })
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/orders-parcels-phone.png` })
    await page.setViewportSize({ width: 1280, height: 900 })

    await page.goto('/orders/settings?tab=tracking', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('orders-settings-live')).toContainText('Off', { timeout: 30_000 })
    await expect(page.getByTestId('orders-settings-email')).toContainText('Orders email')
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/orders-tracking-settings.png` })
    await expect(page.getByTestId('orders-email-no-inbox')).toBeVisible()

    const inbox = await page.request.post('/api/support/inboxes', {
      data: { projectId, name: 'Front desk', slug: `front-${Date.now()}` },
    })
    expect(inbox.ok(), await inbox.text()).toBeTruthy()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByTestId('orders-email-new').click()
    await expect(page.getByTestId('mail-address-behaviour-orders').getByRole('radio')).toBeChecked()
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/orders-email-dialog.png` })
    await page.getByTestId('mail-address-full').fill(`${SLUG}@example.com`)
    await page.getByTestId('mail-address-submit').click()
    // Depending on the mail provider the domain must be verified first, so the list gets its address from the database
    await expect(page.getByTestId('mail-address-error').or(page.getByTestId('orders-email-address'))).toBeVisible()
    const inboxId = (await inbox.json()).data.inbox.id as string
    await db
      .insert(projectMailAddress)
      .values({ id: SLUG, projectId, inboxId, address: `${SLUG}@example.com`, behaviour: 'orders' })
      .onConflictDoNothing()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('orders-email-address')).toContainText(`${SLUG}@example.com`)
  } finally {
    await deleteProjectViaApi(page.request, SLUG)
  }
})
