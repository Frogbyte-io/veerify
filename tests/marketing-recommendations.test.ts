import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))

const { evaluateRecommendations, pickWeeklyActions, RECOMMENDATION_RULES } =
  await import('~/server/services/marketing/recommendations/rules')
const { planRecommendationSync } = await import('~/server/services/marketing/recommendations/plan')
const { acceptRewording } = await import('~/server/services/marketing/recommendations/rewrite')

type Inputs = Parameters<typeof evaluateRecommendations>[0]
type Item = ReturnType<typeof evaluateRecommendations>['items'][number]
type Row = Parameters<typeof planRecommendationSync>[0][number]

const AT = new Date('2026-12-01T00:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

const healthy = {
  at: AT,
  answers: 20,
  mentioned: 15,
  averageRank: 1.5,
  sentiment: { negative: 0, rated: 15 },
  competitors: [{ label: 'Rival', answers: 10 }],
  gaps: [],
  domains: [],
  competitorPrompts: [],
} satisfies NonNullable<Inputs['visibility']>

const gap = (domain: string, action: unknown, answers = 4) => ({
  domain,
  type: 'other',
  answers,
  promptIds: ['p1', 'p2'],
  competitors: [
    { label: 'Rival', answers: 3 },
    { label: 'Other', answers: 1 },
  ],
  action: action as never,
})
const G2 = { kind: 'launch', id: 'g2', name: 'G2' }

function inputs(overrides: Partial<Inputs> = {}): Inputs {
  return {
    visibility: healthy,
    audit: { at: AT, pages: 10, issues: [] },
    search: { at: AT, queries: [] },
    opportunities: { total: 0, newestAt: null, bySource: [] },
    launchKit: {},
    ...overrides,
  }
}
const visibility = (overrides: Partial<typeof healthy> | Record<string, unknown>) =>
  inputs({ visibility: { ...healthy, ...overrides } as Inputs['visibility'] })
const audit = (ruleId: string, details: Record<string, unknown>[], pages = 10) =>
  inputs({ audit: { at: AT, pages, issues: details.map((item) => ({ ruleId, pageUrl: null, details: item })) } })
const query = (overrides = {}) => ({
  query: 'feedback tool',
  clicks: 5,
  impressions: 1200,
  ctr: 5 / 1200,
  position: 3.2,
  ...overrides,
})
const found = (value: Inputs, rule: string) => evaluateRecommendations(value).items.filter((item) => item.rule === rule)

/** Per rule: data that triggers it (with something its evidence must say), and data that must not. */
const CASES: Record<string, { on: Inputs; says: string; off: Record<string, Inputs> }> = {
  'ai-low-mention-rate': {
    on: visibility({ mentioned: 2 }),
    says: '2 of 20 AI answers name you. Rival is in 10.',
    off: { 'named often': visibility({ mentioned: 5 }), 'too few answers': visibility({ answers: 4, mentioned: 0 }) },
  },
  'ai-competitor-ahead': {
    on: visibility({ mentioned: 6 }),
    says: 'Rival is named in 10 of 20 AI answers, you in 6.',
    off: { close: visibility({ mentioned: 8 }), 'said by the low rate': visibility({ mentioned: 2 }) },
  },
  'ai-low-rank': {
    on: visibility({ averageRank: 4.25 }),
    says: 'place 4.3 on average',
    off: { 'near the top': visibility({ averageRank: 3 }), 'no rank': visibility({ averageRank: null }) },
  },
  'ai-negative-sentiment': {
    on: visibility({ sentiment: { negative: 3, rated: 10 } }),
    says: '3 of 10 answers',
    off: {
      one: visibility({ sentiment: { negative: 1, rated: 2 } }),
      'a small share': visibility({ sentiment: { negative: 2, rated: 15 } }),
    },
  },
  'ai-competitor-page-cited': {
    on: visibility({ competitorPrompts: [{ promptId: 'p1', text: 'Best tool?', answers: 3, competitor: 'Rival' }] }),
    says: '3 AI answers to this question cite a page by Rival and none of yours.',
    off: {
      'one answer': visibility({
        competitorPrompts: [{ promptId: 'p1', text: 'Best tool?', answers: 1, competitor: 'Rival' }],
      }),
    },
  },
  'ai-source-gap': {
    on: visibility({ gaps: [gap('blog.example', null)] }),
    says: '4 AI answers to 2 questions cite blog.example and name Rival and Other, but not you.',
    off: {
      'one answer': visibility({ gaps: [gap('blog.example', null, 1)] }),
      'a directory not submitted': visibility({ gaps: [gap('g2.com', G2)] }),
      'a directory that was skipped': { ...visibility({ gaps: [gap('g2.com', G2)] }), launchKit: { g2: 'skipped' } },
    },
  },
  'launch-directory-cited': {
    on: visibility({ domains: [{ domain: 'producthunt.com', answers: 3 }] }),
    says: '3 AI answers cite producthunt.com, and you have not submitted your product there yet.',
    off: {
      submitted: {
        ...visibility({ domains: [{ domain: 'producthunt.com', answers: 3 }] }),
        launchKit: { 'product-hunt': 'submitted' },
      },
      'not a directory': visibility({ domains: [{ domain: 'blog.example', answers: 9 }] }),
    },
  },
  'robots-blocks-search-crawler': {
    on: audit('robots-blocks-search-crawler', [{ bot: 'Googlebot' }]),
    says: 'blocks Googlebot',
    off: { 'no issue': inputs() },
  },
  'robots-blocks-ai-crawler': {
    on: audit('robots-blocks-ai-crawler', [
      { bot: 'PerplexityBot', purpose: 'ai-search' },
      { bot: 'GPTBot', purpose: 'ai-training' },
    ]),
    says: 'blocks PerplexityBot. It looks up pages',
    off: { 'training bots only': audit('robots-blocks-ai-crawler', [{ bot: 'GPTBot', purpose: 'ai-training' }]) },
  },
  'llms-txt-missing': { on: audit('llms-txt-missing', [{}]), says: 'no llms.txt', off: { 'no issue': inputs() } },
  'llms-txt-invalid': {
    on: audit('llms-txt-invalid', [{}]),
    says: 'does not follow the format',
    off: { 'no issue': inputs() },
  },
  'structured-data-missing': {
    on: audit('structured-data-missing', [{}, {}], 4),
    says: '2 of 4 checked pages',
    off: { 'most pages have it': audit('structured-data-missing', [{}], 4) },
  },
  'json-ld-invalid': {
    on: audit('json-ld-invalid', [{}]),
    says: '1 page has structured data',
    off: { 'no issue': inputs() },
  },
  'mentions-unanswered': {
    on: inputs({ opportunities: { total: 6, newestAt: AT, bySource: [{ source: 'reddit', total: 6 }] } }),
    says: '6 opportunities from the last 30 days are waiting, on Reddit.',
    off: { none: inputs() },
  },
  'search-low-ctr': {
    on: inputs({ search: { at: AT, queries: [query(), query({ query: 'other' })] } }),
    says: '“feedback tool” showed you 1,200 times around place 3, and under 1% clicked. 1 more search has the same problem.',
    off: {
      'clicked enough': inputs({ search: { at: AT, queries: [query({ clicks: 100, ctr: 100 / 1200 })] } }),
      'seen rarely': inputs({ search: { at: AT, queries: [query({ impressions: 99, clicks: 0, ctr: 0 })] } }),
      'on page two': inputs({ search: { at: AT, queries: [query({ position: 14 })] } }),
    },
  },
}

describe('recommendation rules', () => {
  it('has a case for every rule', () => {
    expect(Object.keys(CASES).sort()).toEqual(RECOMMENDATION_RULES.map((rule) => rule.id).sort())
  })

  for (const [rule, { on, says, off }] of Object.entries(CASES)) {
    it(`${rule}: says why, and links to where to act`, () => {
      const [item, ...others] = found(on, rule)
      expect(others).toEqual([])
      expect(item!.evidence).toContain(says)
      expect(item!.actionUrl).toMatch(/^\/marketing\//)
      expect(evaluateRecommendations(on)).toEqual(evaluateRecommendations(structuredClone(on)))
    })
    for (const [name, value] of Object.entries(off)) {
      it(`${rule}: silent when ${name}`, () => expect(found(value, rule)).toEqual([]))
    }
  }

  it('finds nothing for a healthy site, and without data only says it does not know', () => {
    expect(evaluateRecommendations(inputs()).items).toEqual([])
    const nothing = evaluateRecommendations(inputs({ visibility: null, audit: null, search: null }))
    expect(nothing.items).toEqual([])
    expect(nothing.unknownRules.has('mentions-unanswered')).toBe(false)
    expect(nothing.unknownRules.size).toBe(RECOMMENDATION_RULES.length - 1)
  })

  it('says one thing once: a cited directory with a gap, and two hosts of one community', () => {
    const { items } = evaluateRecommendations(
      visibility({
        gaps: [
          gap('producthunt.com', { kind: 'launch', id: 'product-hunt', name: 'Product Hunt' }),
          gap('reddit.com', { kind: 'mentions', source: 'reddit' }, 5),
          gap('old.reddit.com', { kind: 'mentions', source: 'reddit' }, 2),
        ],
        domains: [{ domain: 'producthunt.com', answers: 4 }],
      })
    )
    expect(items.map((item) => item.key).sort()).toEqual(['mentions:reddit', 'source:producthunt.com'])
    expect(items.find((item) => item.key === 'mentions:reddit')?.weight).toBe(5)
    expect(items.find((item) => item.rule === 'launch-directory-cited')?.evidence).toContain('name Rival')
  })

  it('ranks by impact times confidence and keeps one kind from filling the week', () => {
    const { items } = evaluateRecommendations({
      ...visibility({ gaps: Array.from({ length: 6 }, (_, i) => gap(`b${i}.example`, null, 8)) }),
      ...{ audit: audit('robots-blocks-search-crawler', [{ bot: 'Googlebot' }]).audit },
      opportunities: { total: 1, newestAt: AT, bySource: [{ source: 'reddit', total: 1 }] },
    })
    expect(items[0]!.key).toBe('robots-search')
    const week = pickWeeklyActions(items)
    expect(week).toHaveLength(5)
    expect(week.map((item) => item.rule)).toContain('mentions-unanswered')
    expect(pickWeeklyActions(items.filter((item) => item.rule === 'ai-source-gap'))).toHaveLength(5)
  })
})

describe('planRecommendationSync', () => {
  const item: Item = {
    key: 'k',
    rule: 'ai-source-gap',
    title: 'T',
    evidence: 'E',
    impact: 2,
    effort: 1,
    confidence: 0.5,
    actionUrl: '/marketing/audit',
    weight: 4,
    subjects: ['a'],
    dataAt: AT,
  }
  const NOW = new Date('2026-12-10T00:00:00Z')
  const row = (overrides: Partial<Row> = {}): Row => ({
    ...item,
    id: 'r',
    siteId: 's',
    aiEvidence: null,
    aiEvidenceFor: null,
    status: 'open',
    snoozedUntil: null,
    decidedWeight: null,
    decidedSubjects: null,
    closedAt: null,
    closedBy: null,
    updatedByUserId: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  })
  const plan = (rows: Row[], items: Item[], unknown: string[] = []) =>
    planRecommendationSync(rows, { items, unknownRules: new Set(unknown) }, NOW)
  const dismissed = row({
    status: 'dismissed',
    closedAt: AT,
    closedBy: 'user',
    decidedWeight: 4,
    decidedSubjects: ['a'],
  })

  it('adds new ones and writes nothing when nothing changed', () => {
    expect(plan([], [item]).inserts).toEqual([item])
    expect(plan([row({ dataAt: new Date(AT) })], [item])).toEqual({ inserts: [], updates: [], deletes: [] })
  })

  it('closes one the data no longer shows, but only drops it when there is no data', () => {
    expect(plan([row()], []).updates[0]!.set).toMatchObject({ status: 'done', closedBy: 'data', closedAt: NOW })
    expect(plan([row()], [], [item.rule])).toEqual({ inserts: [], updates: [], deletes: ['r'] })
    expect(plan([dismissed], [])).toEqual({ inserts: [], updates: [], deletes: [] })
  })

  it('keeps a dismissed one away until the problem grows', () => {
    const status = (next: Partial<Item>) => plan([dismissed], [{ ...item, ...next }]).updates[0]?.set.status
    expect(status({ evidence: 'new numbers', weight: 7 })).toBeUndefined()
    expect(status({ subjects: [] })).toBeUndefined()
    expect(status({ weight: 8 })).toBe('open')
    expect(status({ subjects: ['a', 'b'] })).toBe('open')
  })

  it('reopens a done one only for data measured after it had time to work', () => {
    const done = row({ status: 'done', closedBy: 'user', closedAt: NOW })
    const status = (days: number, from = done) =>
      plan([from], [{ ...item, dataAt: new Date(NOW.getTime() + days * DAY_MS) }]).updates[0]?.set.status
    expect(status(-1)).toBeUndefined()
    expect(status(20)).toBeUndefined()
    expect(status(29)).toBe('open')
    expect(status(-1, row({ status: 'done', closedBy: 'data', closedAt: NOW }))).toBe('open')
  })
})

describe('acceptRewording', () => {
  const original = { title: 'Get named', evidence: '2 of 1,200 answers name you.' }
  it('takes plain text that keeps to the known numbers', () => {
    expect(acceptRewording(original, ' Only 2 of 1,200\n answers name you. ')).toBe('Only 2 of 1,200 answers name you.')
  })
  it('refuses new numbers, links, long and empty text', () => {
    for (const text of ['It will grow 30%.', 'See https://evil.example', 'www.evil.example', 'x'.repeat(401), ' ']) {
      expect(acceptRewording(original, text)).toBeNull()
    }
  })
})
