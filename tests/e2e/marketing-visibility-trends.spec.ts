import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { eq } from 'drizzle-orm'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingSite,
  marketingTerm,
} from '../../server/database/schema/marketing'
import { loginViaProgrammaticPage } from './helpers/auth'
import { db } from './helpers/db'

/** AI visibility over time, against competitors, with a sentiment score (#62). Answers are seeded. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const RUN = Date.now()
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const QUOTE = 'Acme is the calmest way to collect feedback.'

test('shows AI visibility per week and next to competitors', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['marketingEnabled'], name: `E2E Trends ${RUN}`, slug: `e2e-trends-${RUN}` },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  expect((await page.request.post('/api/projects/active', { data: { projectId } })).ok()).toBeTruthy()

  const siteId = randomUUID()
  const promptId = randomUUID()
  const longAgo = new Date(RUN - 100 * WEEK_MS)
  const rivals = ['Rival', 'Second', 'Third', 'Fourth', 'Fifth'].map((label) => ({ id: randomUUID(), label }))
  await db.insert(marketingSite).values({
    id: siteId,
    projectId,
    origin: `https://trends-${RUN}.example.com`,
    verificationToken: randomUUID(),
    verifiedAt: new Date(),
  })
  await db.insert(marketingTerm).values([
    { id: randomUUID(), siteId, kind: 'brand', label: 'Acme', aliases: [], createdAt: longAgo },
    ...rivals.map((rival, i) => ({
      ...rival,
      siteId,
      kind: 'competitor' as const,
      aliases: [],
      createdAt: new Date(longAgo.getTime() + i + 1),
    })),
  ])
  await db.insert(aiVisibilityPrompt).values({ id: promptId, siteId, text: 'Best feedback tool?', tags: ['SEO'] })
  // Eight weeks, oldest first: no run in the fourth, no scores in the first three.
  const weeks = [0, 1, 2, 4, 5, 6, 7].map((week) => ({ week, id: randomUUID() }))
  await db.insert(aiVisibilityRun).values(
    weeks.map((run) => ({
      id: run.id,
      siteId,
      trigger: 'schedule' as const,
      status: 'done' as const,
      providers: ['openai', 'gemini'],
      createdAt: new Date(RUN - (7 - run.week) * WEEK_MS),
    }))
  )
  // OpenAI names the brand in week + 2 of 10 samples, Gemini in half of that.
  await db.insert(aiVisibilityAnswer).values(
    weeks.flatMap(({ week, id: runId }) =>
      ['openai', 'gemini'].flatMap((provider) =>
        Array.from({ length: 10 }, (_, i) => {
          const brandMentioned = i < (provider === 'openai' ? week + 2 : (week + 2) / 2)
          const scored = week > 2
          return {
            id: randomUUID(),
            runId,
            promptId,
            provider,
            model: 'seeded',
            sample: i + 1,
            status: 'done' as const,
            answer: `Seeded. ${QUOTE}`,
            brandMentioned,
            brandRank: brandMentioned ? 1 + ((i + week) % 3) : null,
            brandSentiment: brandMentioned ? 'positive' : null,
            sentimentScore: brandMentioned && scored ? 60 + week * 3 : null,
            framingQuote: brandMentioned && scored ? QUOTE : null,
            competitorsMentioned: rivals
              .filter((_, index) => (i + index * 2 + week) % (index + 2) === 0)
              .map((rival, index) => ({
                termId: rival.id,
                label: rival.label,
                rank: index + 2,
                sentimentScore: scored ? 70 - index * 10 : null,
              })),
          }
        })
      )
    )
  )

  await page.goto('/marketing/ai-visibility', { waitUntil: 'domcontentloaded' })
  const benchmark = page.getByTestId('visibility-benchmark-row')
  const trends = page.getByTestId('visibility-trends')
  const chart = page.getByTestId('visibility-trend-chart')
  const table = page.getByTestId('visibility-trend-table')

  await test.step('the brand next to its competitors, with the change since the run before', async () => {
    await expect(benchmark).toHaveCount(6, { timeout: 30_000 })
    await expect(benchmark.first()).toContainText('Acme')
    // 9 + 5 of 20 now, 8 + 4 of 20 a week before
    await expect(benchmark.first().getByTestId('visibility-benchmark-visibility')).toContainText('70%')
    await expect(benchmark.first().getByTestId('visibility-benchmark-visibility')).toContainText('+10 pts')
    await expect(benchmark.first().getByTestId('visibility-benchmark-sentiment')).toContainText('81')
    await expect(benchmark.first().getByTestId('visibility-benchmark-sentiment')).toContainText('+3')
  })

  await test.step('the chart shows five lines, with a gap where no run finished', async () => {
    await expect(chart).toBeVisible()
    const lines = page.getByTestId('visibility-trend-line')
    await expect(lines).toHaveCount(6)
    await expect(trends.locator('[data-testid="visibility-trend-line"][aria-pressed="true"]')).toHaveCount(5)
    const hidden = trends.locator('[data-testid="visibility-trend-line"][aria-pressed="false"]')
    await expect(hidden).toBeDisabled()
    await expect(table.getByRole('row')).toHaveCount(9)
    await expect(table.getByRole('row').nth(5)).toContainText('No data')

    // Keyboard: from the last week to the one without a run
    await chart.getByRole('group').focus()
    const tooltip = page.getByTestId('visibility-trend-tooltip')
    await expect(tooltip).toContainText('70%')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
    await expect(tooltip).toContainText('No data')
    await lines.first().click()
    await expect(lines.first()).toHaveAttribute('aria-pressed', 'false')
    await expect(hidden.last()).toBeEnabled()
    await lines.first().click()
  })

  await test.step('older answers without a score are a gap', async () => {
    await page.getByTestId('visibility-trend-sentiment').click()
    await page.getByTestId('visibility-trend-view').click()
    await expect(chart).toHaveCount(0)
    const cells = table.getByRole('row').last().getByRole('cell')
    await expect(cells.first()).toContainText('No data')
    await expect(table.getByRole('row').nth(1).getByRole('cell').first()).toHaveText('81')
    await page.getByTestId('visibility-trend-view').click()
  })

  await test.step('split by engine, for the brand and for a competitor', async () => {
    await page.getByTestId('visibility-trend-visibility').click()
    await page.getByTestId('visibility-trend-split').click()
    await page.getByRole('option', { name: 'By engine' }).click()
    await expect(page.getByTestId('visibility-trend-line')).toHaveText(['Google Gemini', 'OpenAI'])
    await expect(table.getByRole('row').nth(1)).toContainText('90%')
    await page.getByTestId('visibility-trend-subject').click()
    await page.getByRole('option', { name: 'Rival' }).click()
    await expect(table.getByRole('row').nth(1)).toContainText('50%')
  })

  await test.step('the filters of the page apply', async () => {
    await page.getByTestId('visibility-filter-provider').click()
    await page.getByRole('option', { name: 'OpenAI' }).click()
    await expect(page.getByTestId('visibility-trend-line')).toHaveText(['OpenAI'])
    await expect(benchmark.first().getByTestId('visibility-benchmark-visibility')).toContainText('90%')
  })

  await test.step('an answer shows its score and the sentence about the brand', async () => {
    await page.getByTestId('visibility-prompt-result').click()
    const answer = page.getByTestId('visibility-answer').first()
    await expect(answer.getByTestId('visibility-answer-sentiment')).toHaveText('Sentiment: 81 of 100')
    await expect(answer.getByTestId('visibility-answer-quote')).toContainText(QUOTE)
  })

  await db.delete(marketingSite).where(eq(marketingSite.id, siteId))
})
