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

/** AI visibility tags, bulk actions, import and filters (#59). Runs and answers are seeded; no provider is called. */
const TEST_EMAIL = process.env.E2E_USER_EMAIL || 'test@preview.local'
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD || 'password123'
const RUN = Date.now()
const DAY_MS = 24 * 60 * 60 * 1000

test('tags, imports and filters AI visibility prompts and results', async ({ page }) => {
  test.slow()
  await loginViaProgrammaticPage(page, { email: TEST_EMAIL, password: TEST_PASSWORD })
  const created = await page.request.post('/api/projects', {
    data: { tools: ['marketingEnabled'], name: `E2E Visibility ${RUN}`, slug: `e2e-visibility-${RUN}` },
  })
  expect(created.status(), await created.text()).toBe(201)
  const projectId = (await created.json()).data.project.id as string
  expect((await page.request.post('/api/projects/active', { data: { projectId } })).ok()).toBeTruthy()

  const siteId = randomUUID()
  const [guide, price] = [randomUUID(), randomUUID()]
  const [older, latest] = [randomUUID(), randomUUID()]
  await db.insert(marketingSite).values({
    id: siteId,
    projectId,
    origin: `https://visibility-${RUN}.example.com`,
    verificationToken: randomUUID(),
    // Mentions opens only for a verified site
    verifiedAt: new Date(),
  })
  await db.insert(marketingTerm).values([
    { id: randomUUID(), siteId, kind: 'brand', label: 'Acme', aliases: [] },
    { id: randomUUID(), siteId, kind: 'competitor', label: 'Rival', aliases: [], competitorDomain: 'rival.example' },
  ])
  await db.insert(aiVisibilityPrompt).values([
    { id: guide, siteId, text: 'Which tool collects feedback best?', createdAt: new Date(RUN - 2000) },
    { id: price, siteId, text: 'Which feedback tool is cheapest?', createdAt: new Date(RUN - 1000) },
  ])
  await db.insert(aiVisibilityRun).values(
    [
      { id: older, days: 10 },
      { id: latest, days: 1 },
    ].map((run) => ({
      id: run.id,
      siteId,
      trigger: 'manual' as const,
      status: 'done' as const,
      providers: ['openai', 'gemini'],
      createdAt: new Date(RUN - run.days * DAY_MS),
    }))
  )
  const answer = (runId: string, promptId: string, provider: string, brandMentioned: boolean) => ({
    id: randomUUID(),
    runId,
    promptId,
    provider,
    model: 'seeded',
    sample: 1,
    status: 'done' as const,
    answer: `Seeded ${runId === latest ? 'latest' : 'older'} answer`,
    brandMentioned,
    citationDomains: [`${provider}-source.example`],
    citations: [
      { url: `https://${provider}-source.example/list?utm_source=openai`, title: 'A list' },
      ...(brandMentioned
        ? [{ url: `https://visibility-${RUN}.example.com/pricing` }]
        : [
            { url: 'https://www.g2.com/best' },
            { url: 'https://www.reddit.com/r/x' },
            { url: 'https://rival.example/' },
          ]),
    ],
    competitorsMentioned: brandMentioned ? [] : [{ label: 'Rival' }],
  })
  // Latest run: 1 of 4 mentions. Both runs: 3 of 8.
  await db
    .insert(aiVisibilityAnswer)
    .values([
      answer(latest, guide, 'openai', true),
      answer(latest, guide, 'gemini', false),
      answer(latest, price, 'openai', false),
      answer(latest, price, 'gemini', false),
      answer(older, guide, 'openai', true),
      answer(older, guide, 'gemini', true),
      answer(older, price, 'openai', false),
      answer(older, price, 'gemini', false),
    ])

  await page.goto('/marketing/ai-visibility', { waitUntil: 'domcontentloaded' })
  const rows = page.getByTestId('visibility-prompt-row')
  const rate = page.getByTestId('visibility-overall-rate')
  await expect(rows).toHaveCount(2, { timeout: 30_000 })
  await expect(rate).toHaveText('25%')

  await test.step('tag one prompt, and both at once', async () => {
    await rows.first().getByTestId('visibility-prompt-tags').click()
    await page.getByTestId('visibility-prompt-tags-search').fill('Guides')
    await page.getByTestId('visibility-prompt-tags-create').click()
    await expect(rows.first().getByTestId('task-label-chip-Guides')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.getByTestId('visibility-select-all').click()
    await expect(page.getByTestId('visibility-selected-count')).toHaveText('2 selected')
    await page.getByTestId('visibility-bulk-tag').click()
    await page.getByTestId('visibility-bulk-tag-search').fill('All of it')
    await page.getByTestId('visibility-bulk-tag-create').click()
    await expect(rows.getByTestId('task-label-chip-All of it')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.getByTestId('visibility-bulk-pause').click()
    await expect(rows.getByRole('switch', { name: 'Activate prompt' })).toHaveCount(2)
    await page.getByTestId('visibility-select-all').click()
  })

  await test.step('filters combine and survive a reload', async () => {
    await page.getByTestId('visibility-filter-tag').click()
    await page.getByRole('option', { name: 'Guides', exact: true }).click()
    await expect(rate).toHaveText('50%')
    await page.getByTestId('visibility-filter-range').click()
    await page.getByRole('option', { name: 'Last 30 days' }).click()
    await expect(rate).toHaveText('75%')
    await expect(page.getByTestId('visibility-run-count')).toContainText('2 finished runs')
    await page.getByTestId('visibility-filter-provider').click()
    await page.getByRole('option', { name: 'OpenAI' }).click()
    await expect(rate).toHaveText('100%')
    await page.getByTestId('visibility-sources-domains').click()
    await expect(page.getByTestId('visibility-sources')).toContainText('openai-source.example')
    await expect(page.getByTestId('visibility-sources')).not.toContainText('gemini-source.example')
    await expect(page).toHaveURL(/tag=Guides/)
    await expect(page).toHaveURL(/engine=openai/)
    await expect(page).toHaveURL(/range=30d/)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(rate).toHaveText('100%', { timeout: 30_000 })
    await expect(page.getByTestId('visibility-filter-tag')).toContainText('Guides')
    await expect(page.getByTestId('visibility-prompt-result')).toHaveCount(1)
  })

  await test.step('answers of each run', async () => {
    await page.getByTestId('visibility-prompt-result').click()
    const dialog = page.getByTestId('visibility-answers-dialog')
    await expect(dialog.getByTestId('visibility-answer')).toHaveCount(1)
    await expect(dialog).toContainText('Seeded latest answer')
    await dialog.getByTestId('visibility-answers-run').click()
    await page.getByRole('option').last().click()
    await expect(dialog).toContainText('Seeded older answer')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()
    await page.getByTestId('visibility-filters-clear').click()
    await expect(rate).toHaveText('25%')
    await expect(page).not.toHaveURL(/tag=/)
  })

  await test.step('import a CSV file and rename a tag', async () => {
    await page.getByTestId('visibility-import').click()
    await page.getByTestId('visibility-import-file').setInputFiles({
      name: 'prompts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('prompt;tags\nWhich tool works, for teams?;guides\nshort;\n'),
    })
    await page.getByTestId('visibility-import-submit').click()
    await expect(page.getByTestId('visibility-import-result')).toContainText('1 prompt added')
    await expect(page.getByTestId('visibility-import-result')).toContainText('Row 3')
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(rows).toHaveCount(3)
    await expect(rows.last().getByTestId('task-label-chip-Guides')).toBeVisible()

    await page.getByTestId('visibility-manage-tags').click()
    await page.getByRole('button', { name: 'Rename Guides' }).click()
    await page.getByLabel('New name for Guides').fill('How to / 100%')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(rows.getByTestId('task-label-chip-How to / 100%')).toHaveCount(2)
    const tags = page.getByTestId('visibility-tags-dialog')
    await tags.getByRole('button', { name: 'Close' }).click()
    await expect(tags).toBeHidden()
  })

  await test.step('sources: gaps, pages, own site and where to act', async () => {
    const sources = page.getByTestId('visibility-sources')
    const gaps = page.getByTestId('visibility-source-row-gaps')
    await sources.getByTestId('visibility-sources-gaps').click()
    await expect(sources).toContainText('3 of 4 answers')
    // Latest run: g2 and Reddit in 3 answers for 2 prompts; never the competitor's own site.
    await expect(gaps.first()).toContainText('g2.com')
    await expect(gaps.first()).toContainText('Rival (3)')
    await expect(gaps.filter({ hasText: 'rival.example' })).toHaveCount(0)

    await sources.getByTestId('visibility-sources-pages').click()
    await expect(sources).toContainText('openai-source.example/list')
    await expect(sources).not.toContainText('utm_source')
    await sources.getByTestId('visibility-sources-own').click()
    await expect(page.getByTestId('visibility-source-row-own')).toContainText('/pricing')
    await expect(page.getByTestId('visibility-competitor-prompt')).toHaveCount(2)

    await sources.getByTestId('visibility-sources-gaps').click()
    await gaps.first().getByTestId('visibility-source-prompts').click()
    await page.getByRole('button', { name: 'Which feedback tool is cheapest?' }).last().click()
    const dialog = page.getByTestId('visibility-answers-dialog')
    await expect(dialog.getByTestId('visibility-answer')).toHaveCount(2)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()

    await gaps.filter({ hasText: 'g2.com' }).getByTestId('visibility-source-action').click()
    await expect(page.getByTestId('launch-card-g2')).toBeInViewport({ timeout: 30_000 })
    await page.goBack()
    await gaps.filter({ hasText: 'reddit.com' }).getByTestId('visibility-source-action').click()
    await expect(page.getByTestId('mentions-source-filter')).toContainText('Reddit', { timeout: 30_000 })
  })

  await db.delete(marketingSite).where(eq(marketingSite.id, siteId))
})
