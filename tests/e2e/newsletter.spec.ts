import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { db } from './helpers/db'
import { loginViaProgrammaticPage, signInAndGetSessionCookie, withAuthHeaders } from './helpers/auth'
import { project } from '../../server/database/schema/feedback'
import { newsletterList, newsletterSubscriber } from '../../server/database/schema/newsletter'

const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'

test.setTimeout(90_000)

/**
 * Newsletter N1 end to end: an admin switches the tool on, creates a list in the dashboard, adds a subscriber
 * (who stays pending until they confirm by email), reads their consent history and deletes them.
 */
test('an admin creates a list, adds a subscriber and sees their consent history', async ({ page, request }) => {
  const sessionCookie = await signInAndGetSessionCookie(request, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const headers = withAuthHeaders(sessionCookie, '/newsletter')
  const activeResponse = await request.get('/api/projects/active', { headers })
  expect(activeResponse.ok()).toBeTruthy()
  const active = (await activeResponse.json()).data.project as { id: string; slug: string }
  await db
    .update(project)
    .set({ settings: sql`coalesce(${project.settings}, '{}'::jsonb) || '{"newsletterEnabled": true}'::jsonb` })
    .where(eq(project.id, active.id))

  const suffix = randomUUID().slice(0, 8)
  const listName = `Product news ${suffix}`
  const subscriberEmail = `reader-${suffix}@example.com`

  try {
    await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
    await page.goto('/newsletter/lists')
    await expect(page.getByTestId('newsletter-lists-page')).toBeVisible()

    await page.getByTestId('newsletter-new-list').click()
    const dialog = page.getByRole('dialog', { name: 'New list' })
    await dialog.getByLabel('Name', { exact: true }).fill(listName)
    await expect(dialog.getByLabel('Slug')).toHaveValue(`product-news-${suffix}`)
    await dialog.getByLabel('Consent text').fill('Send me product news by email. I can unsubscribe at any time.')
    await dialog.getByTestId('newsletter-list-save').click()

    const row = page.locator(`[data-testid="newsletter-list-row"][data-list-slug="product-news-${suffix}"]`)
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Connect' }).click()
    await expect(row.getByTestId('newsletter-list-connect')).toContainText('/api/v1/newsletter/subscribers')

    await page.goto('/newsletter')
    await expect(page.getByTestId('newsletter-subscribers-page')).toBeVisible()
    await page.getByTestId('newsletter-add-subscriber-button').click()
    const add = page.getByRole('dialog', { name: 'Add a subscriber' })
    await add.getByLabel('Email').fill(subscriberEmail)
    await add.getByLabel(listName).check()
    await add.getByRole('button', { name: 'Send confirmation email' }).click()

    const subscriberRow = page.getByTestId('newsletter-subscriber-row').filter({ hasText: subscriberEmail })
    await expect(subscriberRow).toBeVisible()
    await expect(subscriberRow).toContainText('Pending')

    await subscriberRow.click()
    const sheet = page.getByTestId('newsletter-subscriber-sheet')
    await expect(sheet.getByTestId('newsletter-consent-history')).toContainText('Asked to subscribe')
    await expect(sheet.getByTestId('newsletter-consent-history')).toContainText('Send me product news by email.')

    await sheet.getByTestId('newsletter-subscriber-delete').click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(subscriberRow).toHaveCount(0)
  } finally {
    await db.delete(newsletterList).where(eq(newsletterList.projectId, active.id))
    await db.delete(newsletterSubscriber).where(eq(newsletterSubscriber.projectId, active.id))
    await db
      .update(project)
      .set({ settings: sql`coalesce(${project.settings}, '{}'::jsonb) - 'newsletterEnabled'` })
      .where(eq(project.id, active.id))
  }
})
