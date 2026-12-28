import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { eq } from 'drizzle-orm'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingReportRecipient,
  marketingSite,
  marketingTerm,
  mention,
} from '../../server/database/schema/marketing'
import { createReportToken } from '../../server/services/marketing/reports/tokens'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'

/** CSV export, the report email's settings and share links (#64). */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const RUN = Date.now()
/** Unsubscribing holds for the whole workspace, so every run needs its own address */
const CLIENT = `client-${RUN}@example.com`
const DAY_MS = 24 * 60 * 60 * 1000

test('exports, schedules and shares the marketing report', async ({ page, browser }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['marketingEnabled'], name: `E2E Reports ${RUN}`, slug: `e2e-reports-${RUN}` },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  expect((await page.request.post('/api/projects/active', { data: { projectId } })).ok()).toBeTruthy()
  const [siteId, promptId, rival] = [randomUUID(), randomUUID(), randomUUID()]
  await db.insert(marketingSite).values({
    id: siteId,
    projectId,
    origin: `https://reports-${RUN}.example.com`,
    verificationToken: randomUUID(),
    verifiedAt: new Date(),
  })
  await db.insert(marketingTerm).values([
    { id: randomUUID(), siteId, kind: 'brand', label: 'Acme' },
    { id: rival, siteId, kind: 'competitor', label: 'Rival' },
  ])
  await db.insert(aiVisibilityPrompt).values({ id: promptId, siteId, text: 'Best tool, for teams?' })
  for (const days of [2, 9, 40]) {
    const runId = randomUUID()
    const createdAt = new Date(Date.now() - days * DAY_MS)
    await db
      .insert(aiVisibilityRun)
      .values({ id: runId, siteId, trigger: 'manual', status: 'done', providers: ['openai'], createdAt })
    await db.insert(aiVisibilityAnswer).values({
      id: randomUUID(),
      runId,
      promptId,
      provider: 'openai',
      model: 'm',
      sample: 1,
      status: 'done',
      brandMentioned: days < 40,
      brandRank: days < 40 ? 1 : null,
      competitorsMentioned: [{ termId: rival, label: 'Rival', rank: 2 }],
      citations: [{ url: 'https://g2.com/acme', title: 'G2' }],
    })
  }
  await db.insert(mention).values({
    id: randomUUID(),
    siteId,
    source: 'reddit',
    externalId: 'x',
    url: 'https://reddit.com/r/acme/x',
    title: 'Acme is great',
    excerpt: 'Really',
    publishedAt: new Date(),
  })

  await test.step('downloads the answers as CSV', async () => {
    await page.goto('/marketing/ai-visibility', { waitUntil: 'domcontentloaded' })
    await page.getByTestId('marketing-export').click({ timeout: 30_000 })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('marketing-export-answers').click(),
    ])
    expect(download.suggestedFilename()).toMatch(new RegExp(`^e2e-reports-${RUN}-answers-.*\\.csv$`))
    const text = await readFile(await download.path(), 'utf8')
    expect(text.trim().split('\r\n')).toHaveLength(2)
    expect(text).toContain('"Best tool, for teams?"')
  })

  await page.goto('/marketing/settings?tab=reports', { waitUntil: 'domcontentloaded' })
  await test.step('turns the report on and adds an outside address', async () => {
    const toggle = page.getByTestId('report-enabled')
    await expect(toggle).toBeEnabled({ timeout: 30_000 })
    await toggle.click()
    await expect(page.getByText('Nobody gets it yet.')).toBeVisible()
    await page.getByTestId('report-email').fill(CLIENT)
    await page.getByTestId('report-email-add').click()
    await expect(page.getByTestId('report-recipient')).toContainText(CLIENT)
    await expect(page.getByText('The next one goes out on')).toBeVisible()
  })

  await test.step('an unsubscribe link asks first, then takes them off', async () => {
    const [row] = await db
      .select({ id: marketingReportRecipient.id })
      .from(marketingReportRecipient)
      .where(eq(marketingReportRecipient.siteId, siteId))
    const visitor = await browser.newPage()
    await visitor.goto(`/api/marketing/reports/unsubscribe/${createReportToken('unsubscribe', row!.id)}`)
    await visitor.getByRole('button', { name: 'Unsubscribe' }).click()
    await expect(visitor.getByText('You will not get more marketing reports')).toBeVisible()
    await visitor.close()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('report-recipient')).toContainText('Unsubscribed', { timeout: 30_000 })
  })

  await test.step('a share link opens without an account until it is revoked', async () => {
    await page.getByTestId('report-link-name').fill('Client')
    await page.getByTestId('report-link-add').click()
    const link = page.getByTestId('report-link')
    const path = new URL((await link.locator('code').textContent())!).pathname
    const visitor = await browser.newPage()
    const opened = await visitor.goto(path)
    expect(opened!.status()).toBe(200)
    expect(opened!.headers()['x-robots-tag']).toContain('noindex')
    await expect(visitor.getByRole('heading', { level: 1 })).toContainText(`E2E Reports ${RUN}`)
    await expect(visitor.getByTestId('shared-report-figures')).toContainText('100%')
    await expect(visitor.getByTestId('visibility-trend-chart')).toBeVisible()
    await expect(visitor.getByRole('link', { name: 'Acme is great' })).toBeVisible()

    await page.getByTestId('report-link-revoke').click()
    await page.getByTestId('report-link-revoke-confirm').click()
    await expect(link).toHaveCount(0)
    expect((await visitor.goto(path))!.status()).toBe(404)
    await expect(visitor.getByTestId('shared-report-gone')).toBeVisible()
    await visitor.close()
  })
})
