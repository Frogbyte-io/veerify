import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingSite,
  marketingTerm,
} from '../../server/database/schema/marketing'
import type { TrendMetrics } from '../../server/services/marketing/visibility/trend-math'
import { loadVisibilityBenchmark, loadVisibilityTrends } from '../../server/services/marketing/visibility/trends'

/** Weekly AI visibility trends and the competitor benchmark (#62). */
const id = (name: string) => `vt_${name}_${randomUUID()}`
const org = id('org')
const [site, otherSite] = [id('s1'), id('s2')] as const
const [rival, late] = [id('rival'), id('late')] as const
const prompts = { a: id('a'), b: id('b'), other: id('o') }
const runs = { first: id('r1'), second: id('r2'), latest: id('r3'), active: id('r4'), other: id('r5') }
const day = (value: string) => new Date(`${value}T12:00:00.000Z`)

type Answer = typeof aiVisibilityAnswer.$inferInsert
const answer = (runId: string, promptId: string, provider: string, extra: Partial<Answer>): Answer => ({
  id: randomUUID(),
  runId,
  promptId,
  provider,
  model: 'm',
  sample: 1,
  status: 'done',
  brandMentioned: false,
  ...extra,
})
const brand = (brandRank: number, sentimentScore: number | null = null) => ({
  brandMentioned: true,
  brandRank,
  sentimentScore,
})

beforeAll(async () => {
  await db.insert(organization).values({ id: org, name: 'Org', slug: org.toLowerCase(), createdAt: new Date() })
  for (const [i, siteId] of [site, otherSite].entries()) {
    const projectId = id('p')
    await db.insert(project).values({ id: projectId, organizationId: org, slug: `p${i}`, name: `P${i}` })
    await db.insert(marketingSite).values({
      id: siteId,
      projectId,
      origin: `https://${i}.example.com`,
      verificationToken: randomUUID(),
    })
  }
  await db.insert(marketingTerm).values([
    { id: id('b'), siteId: site, kind: 'brand', label: 'Acme', createdAt: day('2026-10-01') },
    { id: rival, siteId: site, kind: 'competitor', label: 'Rival', createdAt: day('2026-10-02') },
    { id: late, siteId: site, kind: 'competitor', label: 'Late', createdAt: day('2026-12-10') },
    { id: id('k'), siteId: site, kind: 'keyword', label: 'feedback', createdAt: day('2026-10-02') },
  ])
  await db.insert(aiVisibilityPrompt).values([
    { id: prompts.a, siteId: site, text: 'A?', tags: ['SEO', 'Guides'] },
    { id: prompts.b, siteId: site, text: 'B?', tags: ['SEO'], locale: 'no' },
    { id: prompts.other, siteId: otherSite, text: 'O?', tags: ['SEO'] },
  ])
  const run = (runId: string, siteId: string, at: string, status: 'done' | 'partial' | 'running' = 'done') => ({
    id: runId,
    siteId,
    trigger: 'manual' as const,
    status,
    providers: ['openai', 'gemini'],
    createdAt: day(at),
  })
  await db
    .insert(aiVisibilityRun)
    .values([
      run(runs.first, site, '2026-11-30'),
      run(runs.second, site, '2026-12-14', 'partial'),
      run(runs.latest, site, '2026-12-21'),
      run(runs.active, site, '2026-12-22', 'running'),
      run(runs.other, otherSite, '2026-12-21'),
    ])
  await db.insert(aiVisibilityAnswer).values([
    // Before scores and term ids: a label only
    answer(runs.first, prompts.a, 'openai', { ...brand(2), competitorsMentioned: [{ label: 'Rival' }] }),
    answer(runs.first, prompts.b, 'openai', { competitorsMentioned: [{ label: 'Removed' }] }),
    answer(runs.second, prompts.a, 'openai', brand(1, 80)),
    answer(runs.second, prompts.b, 'gemini', {
      competitorsMentioned: [{ termId: rival, label: 'Old name', rank: 1, sentimentScore: 60 }],
    }),
    answer(runs.latest, prompts.a, 'openai', {
      ...brand(1, 90),
      competitorsMentioned: [{ termId: rival, label: 'Rival', rank: 2, sentimentScore: 30 }],
    }),
    answer(runs.latest, prompts.a, 'gemini', {
      ...brand(3, 0),
      competitorsMentioned: [
        { termId: rival, label: 'Rival', rank: 1, sentimentScore: null },
        { termId: late, label: 'Late', rank: 2, sentimentScore: 50 },
      ],
    }),
    // Not analysed or failed: never counted
    answer(runs.latest, prompts.b, 'openai', { brandMentioned: null }),
    answer(runs.latest, prompts.b, 'gemini', { status: 'failed', brandMentioned: true }),
    answer(runs.active, prompts.a, 'openai', brand(1, 100)),
    answer(runs.other, prompts.other, 'openai', brand(1, 100)),
  ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
})

const values = (points: (TrendMetrics | null)[], metric: keyof TrendMetrics) =>
  points.map((point) => (point ? point[metric] : null))

describe('loadVisibilityTrends', () => {
  it('gives the brand and each competitor per week, with gaps', async () => {
    const data = await loadVisibilityTrends(site, {}, { split: 'competitor' })
    expect(data.weeks).toEqual(['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21'])
    expect(data.series.map((item) => item.label)).toEqual(['Acme', 'Rival', 'Late'])
    const [acme, rivalSeries, lateSeries] = data.series
    expect(values(acme!.points, 'visibility')).toEqual([0.5, null, 0.5, 1])
    // Older answers have no score: a gap, not 0. The latest has a real 0 in its average.
    expect(values(acme!.points, 'sentiment')).toEqual([null, null, 80, 45])
    expect(values(acme!.points, 'position')).toEqual([2, null, 1, 2])
    expect(values(acme!.points, 'shareOfVoice')).toEqual([0.5, null, 0.5, 0.4])
    expect(values(rivalSeries!.points, 'visibility')).toEqual([0.5, null, 0.5, 1])
    expect(values(rivalSeries!.points, 'sentiment')).toEqual([null, null, 60, 30])
    expect(values(rivalSeries!.points, 'position')).toEqual([null, null, 1, 1.5])
    // Added on December 10: not looked for before
    expect(values(lateSeries!.points, 'visibility')).toEqual([null, null, 0, 0.5])
  })

  it('splits the brand or a competitor by engine and by tag', async () => {
    const engines = await loadVisibilityTrends(site, {}, { split: 'provider' })
    expect(engines.series.map((item) => item.key)).toEqual(['gemini', 'openai'])
    expect(values(engines.series[0]!.points, 'visibility')).toEqual([null, null, 0, 1])
    expect(values(engines.series[1]!.points, 'sentiment')).toEqual([null, null, 80, 90])

    const tags = await loadVisibilityTrends(site, {}, { split: 'tag', subject: rival })
    expect(tags.subject).toBe(rival)
    expect(tags.series.map((item) => item.key)).toEqual(['Guides', 'SEO'])
    expect(values(tags.series[0]!.points, 'visibility')).toEqual([1, null, 0, 1])
    expect(values(tags.series[1]!.points, 'visibility')).toEqual([0.5, null, 0.5, 1])
    expect(values(tags.series[1]!.points, 'sentiment')).toEqual([null, null, 60, 30])
  })

  it('takes the page filters, and a deleted competitor falls back to the brand', async () => {
    const filters = { tag: 'guides', provider: 'openai', locale: 'en', from: day('2026-12-10') }
    const data = await loadVisibilityTrends(site, filters, { split: 'provider', subject: 'gone' })
    expect(data).toMatchObject({ subject: 'brand', weeks: ['2026-12-14', '2026-12-21'], runCount: 2 })
    expect(values(data.series[0]!.points, 'visibility')).toEqual([1, 1])
    const none = await loadVisibilityTrends(site, { from: day('2020-01-01'), to: day('2020-02-01') }, { split: 'tag' })
    expect(none).toMatchObject({ weeks: [], series: [], runCount: 0 })
  })
})

describe('loadVisibilityBenchmark', () => {
  it('compares the latest run with the one before', async () => {
    const data = await loadVisibilityBenchmark(site, {})
    expect(data.period).toMatchObject({ runCount: 1, to: day('2026-12-21') })
    expect(data.previousPeriod).toMatchObject({ runCount: 1, to: day('2026-12-14') })
    const [acme, rivalRow, lateRow] = data.rows
    expect(acme).toMatchObject({
      label: 'Acme',
      isBrand: true,
      current: { answers: 2, visibility: 1, position: 2, shareOfVoice: 0.4, sentiment: 45 },
      change: { visibility: 0.5, position: 1, sentiment: -35 },
    })
    expect(rivalRow!.change).toMatchObject({ visibility: 0.5, position: 0.5, sentiment: -30 })
    expect(lateRow!.change).toMatchObject({ visibility: 0.5, position: null, sentiment: null })
  })

  it('compares a time range with the same length of time before it', async () => {
    const now = day('2026-12-28')
    const data = await loadVisibilityBenchmark(site, { from: day('2026-12-14') }, now)
    expect([data.period?.runCount, data.previousPeriod?.runCount]).toEqual([2, 1])
    expect(data.rows[0]!.change.visibility).toBe(0.25)
    // Added after the earlier time
    expect(data.rows[2]).toMatchObject({ previous: null, change: { visibility: null } })
    const open = await loadVisibilityBenchmark(site, { to: day('2026-12-15') }, now)
    expect(open.previousPeriod).toBeNull()
    const none = await loadVisibilityBenchmark(site, { from: day('2026-12-25') }, now)
    expect(none.rows[0]!.current).toBeNull()
  })
})
