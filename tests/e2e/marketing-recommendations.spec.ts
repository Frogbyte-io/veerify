import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingSite,
  marketingTerm,
  seoAudit,
  seoIssue,
} from '../../server/database/schema/marketing'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'

/** What to do next (#61). Results are seeded; no provider is called. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const RUN = Date.now()

test('shows what to do next, and remembers what was decided', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['marketingEnabled'], name: `E2E Next ${RUN}`, slug: `e2e-next-${RUN}` },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  expect((await page.request.post('/api/projects/active', { data: { projectId } })).ok()).toBeTruthy()

  const [siteId, promptId, runId, auditId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await db.insert(marketingSite).values({
    id: siteId,
    projectId,
    origin: `https://next-${RUN}.example.com`,
    verificationToken: randomUUID(),
    verifiedAt: new Date(),
  })
  await db.insert(marketingTerm).values([
    { id: randomUUID(), siteId, kind: 'brand', label: 'Acme', aliases: [] },
    { id: randomUUID(), siteId, kind: 'competitor', label: 'Rival', aliases: [], competitorDomain: 'rival.example' },
  ])
  await db.insert(aiVisibilityPrompt).values({ id: promptId, siteId, text: 'Which feedback tool is best?' })
  await db
    .insert(aiVisibilityRun)
    .values({ id: runId, siteId, trigger: 'manual', status: 'done', providers: ['openai'], finishedAt: new Date() })
  await db.insert(aiVisibilityAnswer).values(
    Array.from({ length: 6 }, (_, sample) => ({
      id: randomUUID(),
      runId,
      promptId,
      provider: 'openai',
      model: 'm',
      sample,
      status: 'done' as const,
      brandMentioned: sample < 3,
      competitorsMentioned: [{ label: 'Rival' }],
      citations: [{ url: 'https://www.producthunt.com/products/rival' }],
    }))
  )
  await db.insert(seoAudit).values({
    id: auditId,
    siteId,
    trigger: 'manual',
    status: 'done',
    pageLimit: 10,
    pagesFetched: 2,
    finishedAt: new Date(),
  })
  await db.insert(seoIssue).values({
    id: randomUUID(),
    auditId,
    ruleId: 'robots-blocks-ai-crawler',
    severity: 'warning',
    details: { bot: 'PerplexityBot', purpose: 'ai-search' },
  })

  await page.goto('/marketing', { waitUntil: 'domcontentloaded' })
  const week = page.getByTestId('recommendations-week')
  await expect(week.getByTestId('recommendation').first()).toContainText('Your robots.txt blocks PerplexityBot')
  await week.getByTestId('recommendations-all').click()
  await expect(page).toHaveURL(/\/marketing\/recommendations$/)

  // Dismissing takes it off the list, also after a reload, until it is reopened
  const robots = week.getByTestId('recommendation').filter({ hasText: 'PerplexityBot' })
  await robots.getByTestId('recommendation-menu').click()
  await page.getByTestId('recommendation-dismiss').click()
  await expect(robots).toHaveCount(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const closed = page.getByTestId('recommendations-closed')
  await expect(closed).toContainText('Let AI assistants read your site')
  await expect(robots).toHaveCount(0)
  await closed.getByRole('button', { name: 'Reopen' }).click()
  await expect(robots).toBeVisible()

  // Without an AI key the wording stays off, and says why
  await page.getByTestId('recommendations-ai').click()
  await expect(page.getByText('Add an AI key in Workspace settings first')).toBeVisible()
  await expect(page.getByTestId('recommendations-ai')).toHaveAttribute('aria-checked', 'false')

  // The action opens the place to do it, and doing it there closes the recommendation
  const listing = week.getByTestId('recommendation').filter({ hasText: 'List your product on Product Hunt' })
  await expect(listing).toContainText('name Rival, but not you')
  await listing.getByTestId('recommendation-open').click()
  await expect(page).toHaveURL(/\/marketing\/launch\?item=product-hunt$/)
  const saved = await page.request.put(`/api/marketing/projects/${projectId}/launch-kit/product-hunt`, {
    data: { status: 'submitted' },
  })
  expect(saved.ok()).toBeTruthy()
  await page.goto('/marketing/recommendations', { waitUntil: 'domcontentloaded' })
  await expect(robots).toBeVisible()
  await expect(listing).toHaveCount(0)
})
