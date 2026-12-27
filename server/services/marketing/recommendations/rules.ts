/** What a site should do next, from data Veerify already has (#61). Pure and deterministic: no LLM, no database. */

import { sourceAction, type SourceAction } from '~/server/services/marketing/visibility/sources'
import type { LaunchKitStatus } from '~/server/database/schema/marketing'

/** 1 low, 2 medium, 3 high */
export type Level = 1 | 2 | 3

export interface Recommendation {
  /** What it is about; one recommendation per key and site, whichever rule found it */
  key: string
  rule: string
  title: string
  evidence: string
  impact: Level
  effort: Level
  /** 0..1: how sure the data is */
  confidence: number
  actionUrl: string
  /** Size of the problem. A dismissed one returns when this doubles... */
  weight: number
  /** ...or when something new is in here (a newly blocked crawler, say). */
  subjects: string[]
  /** When the data was measured */
  dataAt: Date
}

interface GapRow {
  domain: string
  type: string
  answers: number
  promptIds: string[]
  competitors: { label: string; answers: number }[]
  action: SourceAction | null
}

export interface VisibilityInput {
  at: Date
  /** Answers that could be checked for the brand, and those that name it */
  answers: number
  mentioned: number
  averageRank: number | null
  sentiment: { negative: number; rated: number }
  competitors: { label: string; answers: number }[]
  gaps: GapRow[]
  domains: { domain: string; answers: number }[]
  competitorPrompts: { promptId: string; text: string; answers: number; competitor: string | null }[]
}

export interface AuditInput {
  at: Date
  pages: number
  issues: { ruleId: string; pageUrl: string | null; details: Record<string, unknown> }[]
}

export interface SearchInput {
  at: Date
  queries: { query: string; clicks: number; impressions: number; ctr: number; position: number }[]
}

export interface OpportunityInput {
  total: number
  newestAt: Date | null
  bySource: { source: string; total: number }[]
}

export interface RecommendationInputs {
  /** null: nothing measured, so nothing is known either way */
  visibility: VisibilityInput | null
  audit: AuditInput | null
  search: SearchInput | null
  opportunities: OpportunityInput
  launchKit: Record<string, LaunchKitStatus>
}

interface Rule {
  id: string
  needs: 'visibility' | 'audit' | 'search' | 'opportunities'
  /** Days after "done" before data that still shows the problem reopens it: engines and searches react slowly */
  settleDays: number
  evaluate(inputs: RecommendationInputs): Recommendation[]
}

type Draft = Omit<Recommendation, 'rule' | 'dataAt' | 'weight' | 'subjects'> &
  Partial<Pick<Recommendation, 'weight' | 'subjects' | 'dataAt'>>

function rule<K extends Rule['needs']>(
  id: string,
  needs: K,
  settleDays: number,
  evaluate: (input: NonNullable<RecommendationInputs[K]>, all: RecommendationInputs) => Draft[]
): Rule {
  return {
    id,
    needs,
    settleDays,
    evaluate(all) {
      const input = all[needs]
      if (!input) return []
      const at = 'at' in input ? input.at : new Date(0)
      return evaluate(input as NonNullable<RecommendationInputs[K]>, all).map((draft) => ({
        weight: 1,
        subjects: [],
        dataAt: at,
        ...draft,
        rule: id,
      }))
    },
  }
}

/** Fewer answers than this say nothing about a rate. */
const MIN_ANSWERS = 5
/** A source or page in one answer is chance. */
const MIN_SOURCE_ANSWERS = 2
const AI_PAGE = '/marketing/ai-visibility'

const number = (value: number) => new Intl.NumberFormat('en-US').format(Math.round(value))
const percent = (value: number) => (value > 0 && value < 0.01 ? 'under 1%' : `${Math.round(value * 100)}%`)
const plural = (count: number, one: string, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`

function list(items: string[]): string {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

const quote = (text: string, max = 90) => `“${text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text}”`

/** More questions make a finding surer than more answers to the same one. */
const promptConfidence = (prompts: number) => Math.min(0.9, 0.4 + 0.1 * prompts)

function shareImpact(share: number): Level {
  if (share >= 0.3) return 3
  return share >= 0.12 ? 2 : 1
}

const notSubmitted = (status: LaunchKitStatus | undefined) => !status || status === 'todo' || status === 'in_progress'

const MENTION_SOURCE_LABELS: Record<string, string> = {
  reddit: 'Reddit',
  hackernews: 'Hacker News',
  bluesky: 'Bluesky',
}

function gapEvidence(gap: GapRow) {
  const rivals = list(gap.competitors.slice(0, 2).map((competitor) => competitor.label))
  return `${plural(gap.answers, 'AI answer')} to ${plural(gap.promptIds.length, 'question')} cite ${gap.domain} and name ${rivals}, but not you.`
}

function siteIssue(id: string, build: (details: Record<string, unknown>[], input: AuditInput) => Draft[]) {
  return rule(id, 'audit', 0, (input) => {
    const found = input.issues.filter((issue) => issue.ruleId === id).map((issue) => issue.details)
    return found.length ? build(found, input) : []
  })
}

/** Click rate an average result gets at positions 1 to 10; a rough public benchmark, used at half its value. */
const EXPECTED_CTR = [0.28, 0.15, 0.1, 0.07, 0.05, 0.04, 0.03, 0.025, 0.02, 0.02]
const MIN_IMPRESSIONS = 100
const MIN_MISSED_CLICKS = 5

export const RECOMMENDATION_RULES: Rule[] = [
  rule('ai-low-mention-rate', 'visibility', 28, (input) => {
    if (input.answers < MIN_ANSWERS || input.mentioned / input.answers >= 0.25) return []
    const leader = input.competitors[0]
    const rival = leader && leader.answers > input.mentioned ? ` ${leader.label} is in ${number(leader.answers)}.` : ''
    return [
      {
        key: 'ai-presence',
        title: 'Get named in more AI answers',
        evidence: `${number(input.mentioned)} of ${plural(input.answers, 'AI answer')} name you.${rival} Start with the questions that name you least.`,
        impact: 3,
        effort: 3,
        confidence: Math.min(0.8, 0.4 + input.answers / 100),
        actionUrl: AI_PAGE,
      },
    ]
  }),

  rule('ai-competitor-ahead', 'visibility', 28, (input) => {
    const leader = input.competitors[0]
    // Under 25% the rule above says the same thing
    if (!leader || input.answers < MIN_ANSWERS || input.mentioned / input.answers < 0.25) return []
    if (leader.answers < 3 || leader.answers < input.mentioned * 1.5) return []
    return [
      {
        key: 'ai-share-of-voice',
        title: `Close the gap to ${leader.label} in AI answers`,
        evidence: `${leader.label} is named in ${number(leader.answers)} of ${plural(input.answers, 'AI answer')}, you in ${number(input.mentioned)}.`,
        impact: 2,
        effort: 3,
        confidence: Math.min(0.8, 0.4 + input.answers / 100),
        actionUrl: AI_PAGE,
        subjects: [leader.label],
      },
    ]
  }),

  rule('ai-low-rank', 'visibility', 28, (input) => {
    if (input.averageRank === null || input.mentioned < MIN_ANSWERS || input.averageRank <= 3) return []
    return [
      {
        key: 'ai-rank',
        title: 'Move up in the lists AI assistants give',
        evidence: `When AI answers name you, you come at place ${input.averageRank.toFixed(1)} on average. Say on your site who you are the best choice for.`,
        impact: 2,
        effort: 2,
        confidence: 0.5,
        actionUrl: AI_PAGE,
        weight: input.averageRank,
      },
    ]
  }),

  rule('ai-negative-sentiment', 'visibility', 28, ({ sentiment }) => {
    if (sentiment.negative < 2 || sentiment.negative / sentiment.rated < 0.2) return []
    return [
      {
        key: 'ai-sentiment',
        title: 'See why AI answers describe you negatively',
        evidence: `${number(sentiment.negative)} of ${plural(sentiment.rated, 'answer')} that describe you are negative. Read them, then correct what is outdated at its source.`,
        impact: 3,
        effort: 2,
        confidence: Math.min(0.9, 0.5 + sentiment.negative / 20),
        actionUrl: AI_PAGE,
        weight: sentiment.negative,
      },
    ]
  }),

  rule('ai-competitor-page-cited', 'visibility', 28, (input) =>
    input.competitorPrompts
      .filter((prompt) => prompt.answers >= MIN_SOURCE_ANSWERS)
      .map((prompt) => ({
        key: `prompt:${prompt.promptId}`,
        title: `Publish a page that answers ${quote(prompt.text)}`,
        evidence: `${plural(prompt.answers, 'AI answer')} to this question cite ${prompt.competitor ? `a page by ${prompt.competitor}` : 'a competitor’s page'} and none of yours.`,
        impact: 2 as const,
        effort: 2 as const,
        confidence: Math.min(0.8, 0.4 + 0.1 * prompt.answers),
        actionUrl: AI_PAGE,
        weight: prompt.answers,
      }))
  ),

  rule('ai-source-gap', 'visibility', 28, (input, { launchKit }) =>
    input.gaps.flatMap((gap): Draft[] => {
      if (gap.answers < MIN_SOURCE_ANSWERS) return []
      const { action } = gap
      // An unsubmitted directory is the next rule's; one that was skipped or turned us down is settled
      if (action?.kind === 'launch' && !['submitted', 'live'].includes(launchKit[action.id] ?? 'todo')) return []
      const base = {
        key: `source:${gap.domain}`,
        evidence: gapEvidence(gap),
        impact: shareImpact(gap.answers / Math.max(1, input.answers)),
        confidence: promptConfidence(gap.promptIds.length),
        weight: gap.answers,
      }
      if (action?.kind === 'mentions') {
        const label = MENTION_SOURCE_LABELS[action.source] ?? gap.domain
        return [
          {
            ...base,
            // reddit.com and old.reddit.com are one place
            key: `mentions:${action.source}`,
            title: `Join the conversations on ${label}`,
            effort: 1,
            actionUrl: `/marketing/mentions?source=${action.source}`,
          },
        ]
      }
      if (action?.kind === 'launch') {
        return [
          {
            ...base,
            title: `Improve your listing on ${action.name}`,
            effort: 1,
            actionUrl: `/marketing/launch?item=${encodeURIComponent(action.id)}`,
          },
        ]
      }
      return [{ ...base, title: `Get mentioned on ${gap.domain}`, effort: 3, actionUrl: AI_PAGE }]
    })
  ),

  rule('launch-directory-cited', 'visibility', 28, (input, { launchKit }) =>
    input.domains.flatMap((row): Draft[] => {
      const action = sourceAction(row.domain)
      if (action?.kind !== 'launch' || row.answers < MIN_SOURCE_ANSWERS || !notSubmitted(launchKit[action.id])) {
        return []
      }
      const gap = input.gaps.find((item) => item.domain === row.domain)
      const impact = shareImpact(row.answers / Math.max(1, input.answers))
      return [
        {
          key: `source:${row.domain}`,
          title: `List your product on ${action.name}`,
          evidence: gap
            ? `${gapEvidence(gap)} You have not submitted it there yet.`
            : `${plural(row.answers, 'AI answer')} cite ${row.domain}, and you have not submitted your product there yet.`,
          impact: gap && impact < 3 ? ((impact + 1) as Level) : impact,
          effort: 1,
          confidence: gap ? Math.max(0.6, promptConfidence(gap.promptIds.length)) : 0.6,
          actionUrl: `/marketing/launch?item=${encodeURIComponent(action.id)}`,
          weight: row.answers,
        },
      ]
    })
  ),

  siteIssue('robots-blocks-search-crawler', (issues) => {
    const bots = issues.map((details) => String(details.bot)).sort()
    return [
      {
        key: 'robots-search',
        title: `Let ${list(bots)} read your site`,
        evidence: `Your robots.txt blocks ${list(bots)}, so your pages cannot show up in ${bots.length === 1 ? 'its' : 'their'} search results.`,
        impact: 3,
        effort: 1,
        confidence: 1,
        actionUrl: '/marketing/audit',
        subjects: bots,
      },
    ]
  }),

  siteIssue('robots-blocks-ai-crawler', (issues) => {
    // Blocking a bot that only collects training data can be a choice; it does not hide you from answers
    const bots = issues
      .filter((details) => details.purpose !== 'ai-training')
      .map((details) => String(details.bot))
      .sort()
    if (bots.length === 0) return []
    return [
      {
        key: 'robots-ai',
        title: 'Let AI assistants read your site',
        evidence: `Your robots.txt blocks ${list(bots)}. ${bots.length === 1 ? 'It looks' : 'They look'} up pages while answering, so your own site cannot be cited there.`,
        impact: 3,
        effort: 1,
        confidence: 0.95,
        actionUrl: '/marketing/audit',
        subjects: bots,
      },
    ]
  }),

  siteIssue('llms-txt-missing', () => [
    {
      key: 'llms-txt',
      title: 'Publish an llms.txt file',
      evidence:
        'Your site has no llms.txt. It is a short guide to your site for AI tools, and Veerify can write it for you.',
      impact: 1,
      effort: 1,
      // Few engines say they read it
      confidence: 0.5,
      actionUrl: AI_PAGE,
      subjects: ['missing'],
    },
  ]),

  siteIssue('llms-txt-invalid', () => [
    {
      key: 'llms-txt',
      title: 'Fix your llms.txt file',
      evidence: 'Your llms.txt does not follow the format, so AI tools may read it wrong or not at all.',
      impact: 1,
      effort: 1,
      confidence: 0.6,
      actionUrl: '/marketing/audit',
      subjects: ['invalid'],
    },
  ]),

  siteIssue('structured-data-missing', (issues, input) => {
    if (input.pages === 0 || issues.length / input.pages < 0.5) return []
    return [
      {
        key: 'structured-data',
        title: 'Add structured data to your pages',
        evidence: `${number(issues.length)} of ${plural(input.pages, 'checked page')} have no structured data (JSON-LD), which tells search engines and AI what a page is about.`,
        impact: 2,
        effort: 2,
        confidence: 0.6,
        actionUrl: '/marketing/audit',
        weight: issues.length,
      },
    ]
  }),

  siteIssue('json-ld-invalid', (issues) => [
    {
      key: 'structured-data-invalid',
      title: 'Fix broken structured data',
      evidence: `${plural(issues.length, 'page')} ${issues.length === 1 ? 'has' : 'have'} structured data (JSON-LD) that cannot be read, so it is ignored.`,
      impact: 2,
      effort: 1,
      confidence: 0.8,
      actionUrl: '/marketing/audit',
      weight: issues.length,
    },
  ]),

  rule('mentions-unanswered', 'opportunities', 0, (input) => {
    if (input.total === 0 || !input.newestAt) return []
    const sources = input.bySource.slice(0, 3).map((row) => MENTION_SOURCE_LABELS[row.source] ?? row.source)
    return [
      {
        key: 'mentions-unanswered',
        title: `Reply to ${input.total === 1 ? 'a post' : `${number(input.total)} posts`} where people look for a product like yours`,
        evidence: `${plural(input.total, 'opportunity', 'opportunities')} from the last 30 days ${input.total === 1 ? 'is' : 'are'} waiting, on ${list(sources)}. Replies help most while a thread is new.`,
        impact: input.total >= 5 ? 3 : 2,
        effort: 1,
        confidence: 0.7,
        actionUrl: '/marketing/mentions?kind=opportunity',
        weight: input.total,
        dataAt: input.newestAt,
      },
    ]
  }),

  rule('search-low-ctr', 'search', 28, (input) => {
    const weak = input.queries
      .map((row) => {
        const expected = EXPECTED_CTR[Math.max(1, Math.round(row.position)) - 1] ?? 0
        return { ...row, expected, missed: row.impressions * expected - row.clicks }
      })
      .filter((row) => row.impressions >= MIN_IMPRESSIONS && row.ctr < row.expected / 2)
      .sort((a, b) => b.missed - a.missed || a.query.localeCompare(b.query))
    const missed = weak.reduce((sum, row) => sum + row.missed, 0)
    const [top, ...rest] = weak
    if (!top || missed < MIN_MISSED_CLICKS) return []
    const more = rest.length
      ? ` ${plural(rest.length, 'more search', 'more searches')} ${rest.length === 1 ? 'has' : 'have'} the same problem.`
      : ''
    return [
      {
        key: 'search-low-ctr',
        title: 'Rewrite titles that people see but do not click',
        evidence: `${quote(top.query, 60)} showed you ${plural(top.impressions, 'time')} around place ${Math.max(1, Math.round(top.position))}, and ${percent(top.ctr)} clicked.${more}`,
        impact: missed >= 100 ? 3 : missed >= 20 ? 2 : 1,
        effort: 1,
        confidence: 0.7,
        actionUrl: '/marketing/search',
        weight: missed,
      },
    ]
  }),
]

interface Ranked {
  key: string
  impact: number
  effort: number
  confidence: number
  weight: number
}

export const recommendationScore = (item: Pick<Ranked, 'impact' | 'confidence'>) => item.impact * item.confidence

/** Impact times confidence; the easier one first when they are equal. */
export function compareRecommendations(a: Ranked, b: Ranked): number {
  return (
    recommendationScore(b) - recommendationScore(a) ||
    a.effort - b.effort ||
    b.weight - a.weight ||
    a.key.localeCompare(b.key)
  )
}

/** Every recommendation the data supports, ranked, at most one per key. */
export function evaluateRecommendations(inputs: RecommendationInputs) {
  const best = new Map<string, Recommendation>()
  for (const item of RECOMMENDATION_RULES.flatMap((entry) => entry.evaluate(inputs))) {
    const known = best.get(item.key)
    if (!known || compareRecommendations(item, known) < 0) best.set(item.key, item)
  }
  return {
    items: [...best.values()].sort(compareRecommendations),
    /** Rules without data: their recommendations are neither found nor solved */
    unknownRules: new Set(RECOMMENDATION_RULES.filter((entry) => !inputs[entry.needs]).map((entry) => entry.id)),
  }
}

/** Actions shown for a week, and how many one rule may fill before the others had their turn. */
export const WEEKLY_ACTIONS = 5
const PER_RULE = 2

export function pickWeeklyActions<T extends { rule: string }>(ranked: T[]): T[] {
  const perRule = new Map<string, number>()
  const first: T[] = []
  const later: T[] = []
  for (const item of ranked) {
    const used = perRule.get(item.rule) ?? 0
    perRule.set(item.rule, used + 1)
    ;(used < PER_RULE ? first : later).push(item)
  }
  const picked = new Set([...first, ...later].slice(0, WEEKLY_ACTIONS))
  return ranked.filter((item) => picked.has(item))
}
