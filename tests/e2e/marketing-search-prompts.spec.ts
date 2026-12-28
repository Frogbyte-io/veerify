import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { gscConnection, gscQueryStat, marketingSite, marketingTerm } from '../../server/database/schema/marketing'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'

/** AI visibility prompts from Search Console queries (#63). Searches are seeded; Google and AI are never called. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const RUN = Date.now()

test('suggests prompts from Google searches', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['marketingEnabled'], name: `E2E Searches ${RUN}`, slug: `e2e-searches-${RUN}` },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  expect((await page.request.post('/api/projects/active', { data: { projectId } })).ok()).toBeTruthy()
  const siteId = randomUUID()
  await db.insert(marketingSite).values({
    id: siteId,
    projectId,
    origin: `https://searches-${RUN}.example.com`,
    verificationToken: randomUUID(),
    verifiedAt: new Date(),
  })
  await db.insert(marketingTerm).values([{ id: randomUUID(), siteId, kind: 'brand', label: 'Acme', aliases: [] }])

  await page.goto('/marketing/ai-visibility', { waitUntil: 'domcontentloaded' })
  const open = page.getByTestId('visibility-from-search')
  const panel = page.getByTestId('visibility-search-suggestions')
  await expect(open).toBeEnabled({ timeout: 30_000 })

  await test.step('without a connection it says so and does not fail', async () => {
    await open.click()
    await expect(page.getByTestId('visibility-search-status')).toContainText('Search Console')
    await panel.getByRole('button', { name: 'Close search suggestions' }).click()
    await expect(panel).toHaveCount(0)
  })

  await db.insert(gscConnection).values({
    siteId,
    encryptedRefreshToken: 'seeded',
    propertyUrl: 'sc-domain:example.com',
    status: 'connected',
  })
  await db.insert(gscQueryStat).values(
    (
      [
        ['best feedback tool for startups', 1200],
        ['how to collect user feedback', 340],
        ['acme vs rival', 5000],
        ['beste verktøy for tilbakemeldinger', 80],
      ] as const
    ).map(([query, impressions]) => ({
      siteId,
      periodEnd: '2026-12-21',
      query,
      impressions,
      clicks: 3,
      ctr: 0.01,
      position: 7,
    }))
  )

  await test.step('lists questions with their impressions and tracks one', async () => {
    await open.click()
    const items = page.getByTestId('visibility-search-suggestion')
    await expect(items).toHaveCount(3)
    await expect(items.first()).toContainText('What is the best feedback tool for startups?')
    await expect(items.first()).toContainText(/1.?200 impressions/)
    await expect(panel).not.toContainText('acme vs rival')
    await items
      .first()
      .getByRole('button', { name: /^Add suggestion/ })
      .click()
    await expect(items).toHaveCount(2)
    const row = page.getByTestId('visibility-prompt-row')
    await expect(row).toHaveCount(1)
    await expect(row.getByTestId('visibility-prompt-search')).toContainText(/1.?200 impressions on Google/)

    await items
      .last()
      .getByRole('button', { name: /^Add suggestion/ })
      .click()
    await expect(row.last()).toContainText('Norwegian')
    await items.first().getByRole('button', { name: 'Dismiss suggestion' }).click()
    await expect(page.getByTestId('visibility-search-empty')).toBeVisible()
  })

  await test.step('the impressions are still there after a reload', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('visibility-prompt-search').first()).toContainText(/1.?200 impressions/, {
      timeout: 30_000,
    })
  })

  await test.step('without an AI key the wording stays, with an explanation', async () => {
    await open.click()
    await page.getByTestId('visibility-search-reword').click()
    await expect(panel.getByRole('alert')).toContainText('API key')
    await expect(page.getByTestId('visibility-search-suggestion')).toHaveCount(1)
  })

  await db.delete(marketingSite).where(eq(marketingSite.id, siteId))
})
