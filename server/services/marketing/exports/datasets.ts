/**
 * The CSV files of Marketing (#64). Each one has what its page shows, with the page's filters: never a key, a token or
 * anything about the people working in the project. Rows are read and sent in batches.
 */

import { and, asc, desc, eq, lt, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { engineLabel } from '~/lib/visibility-filters'
import { db } from '~/server/database/drizzle'
import {
  aiVisibilityAnswer,
  marketingTerm,
  mention,
  seoAudit,
  seoIssue,
  type marketingSite,
} from '~/server/database/schema/marketing'
import { AUDIT_RULES } from '~/server/services/marketing/audit/rules'
import { citedSource } from '~/server/services/marketing/visibility/citations'
import { filterPrompts, visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import {
  answerConditions,
  loadVisibilitySources,
  selectRuns,
  sitePrompts,
} from '~/server/services/marketing/visibility/results'
import { loadVisibilityTrends } from '~/server/services/marketing/visibility/trends'
import { csvList, type CsvBatches, type CsvValue } from '~/server/utils/csv'

type Site = Pick<typeof marketingSite.$inferSelect, 'id' | 'origin'>
type VisibilityFilters = z.infer<typeof visibilityFilterSchema>

const MENTION_BATCH = 500

/** 0.4167 rather than 0.416666…: a share stays a number that a spreadsheet can format. */
const rounded = (value: number | null | undefined, digits = 4) =>
  value === null || value === undefined ? null : Number(value.toFixed(digits))

export const MENTION_STATUSES = ['new', 'seen', 'dismissed', 'escalated'] as const
export const MENTION_KINDS = ['mention', 'competitor', 'opportunity'] as const
export const MENTION_SOURCES = ['hackernews', 'reddit', 'bluesky'] as const

const mentionFilterSchema = z.object({
  status: z.enum(MENTION_STATUSES).optional(),
  kind: z.enum(MENTION_KINDS).optional(),
  source: z.enum(MENTION_SOURCES).optional(),
})
const issueFilterSchema = z.object({ auditId: z.string().min(1).max(100).optional() })

/** AI answers of the runs the page shows, newest run first. */
async function* answerRows(site: Site, filters: VisibilityFilters): CsvBatches {
  const [{ runs }, prompts] = await Promise.all([selectRuns(site.id, filters), sitePrompts(site.id)])
  const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]))
  const conditions = answerConditions(filters, filterPrompts(prompts, filters))
  for (const run of runs) {
    const answers = await db
      .select({
        promptId: aiVisibilityAnswer.promptId,
        provider: aiVisibilityAnswer.provider,
        sample: aiVisibilityAnswer.sample,
        brandMentioned: aiVisibilityAnswer.brandMentioned,
        brandRank: aiVisibilityAnswer.brandRank,
        brandSentiment: aiVisibilityAnswer.brandSentiment,
        sentimentScore: aiVisibilityAnswer.sentimentScore,
        framingQuote: aiVisibilityAnswer.framingQuote,
        competitorsMentioned: aiVisibilityAnswer.competitorsMentioned,
        citations: aiVisibilityAnswer.citations,
      })
      .from(aiVisibilityAnswer)
      .where(and(eq(aiVisibilityAnswer.runId, run.id), ...conditions))
      .orderBy(asc(aiVisibilityAnswer.promptId), asc(aiVisibilityAnswer.provider), asc(aiVisibilityAnswer.sample))
    yield answers.map((answer): CsvValue[] => {
      const prompt = byId.get(answer.promptId)
      // Gemini names only the site it read, so that source is a domain and not a page
      const sources = answer.citations.map(citedSource).map((source) => source && (source.url ?? source.domain))
      return [
        run.createdAt,
        prompt?.text,
        csvList(prompt?.tags ?? []),
        prompt?.locale,
        engineLabel(answer.provider),
        answer.sample,
        answer.brandMentioned,
        answer.brandRank,
        answer.brandSentiment,
        answer.sentimentScore,
        answer.framingQuote,
        csvList(answer.competitorsMentioned.map(({ label, rank }) => (rank ? `${label} (#${rank})` : label))),
        csvList([...new Set(sources)]),
      ]
    })
  }
}

/** The weekly figures of the brand and every competitor, as in the Over time table. */
async function* weeklyRows(site: Site, filters: VisibilityFilters): CsvBatches {
  const trends = await loadVisibilityTrends(site.id, filters, { split: 'competitor' })
  yield trends.weeks.flatMap((week, index) =>
    trends.series.map((series): CsvValue[] => {
      const point = series.points[index]
      return [
        week,
        series.label,
        series.key === 'brand' ? 'You' : 'Competitor',
        point?.answers ?? 0,
        rounded(point?.visibility),
        rounded(point?.position, 2),
        rounded(point?.shareOfVoice),
        rounded(point?.sentiment, 1),
      ]
    })
  )
}

/** Every cited site, then every cited page. */
async function* sourceRows(site: Site, filters: VisibilityFilters): CsvBatches {
  const sources = await loadVisibilitySources(site, filters, { limit: Infinity })
  const gaps = new Map(sources.gaps.map((gap) => [gap.domain, gap]))
  type Source = (typeof sources.domains)[number]
  const row = (source: Source, page: { url: string; title: string | null } | null): CsvValue[] => {
    const gap = page ? undefined : gaps.get(source.domain)
    return [
      page ? 'Page' : 'Site',
      source.domain,
      page?.url,
      page?.title,
      source.type,
      source.competitor,
      source.answers,
      rounded(source.share),
      csvList(source.providers.map(engineLabel)),
      source.promptIds.length,
      page ? null : (gap?.answers ?? 0),
      csvList(gap?.competitors.map((competitor) => competitor.label) ?? []),
    ]
  }
  yield sources.domains.map((source) => row(source, null))
  yield sources.pages.map((page) => row(page, page))
}

const SEVERITIES = ['error', 'warning', 'notice']

/** Every issue of one audit (the latest finished one unless asked for), the most severe rules first. */
async function* issueRows(site: Site, { auditId }: z.infer<typeof issueFilterSchema>): CsvBatches {
  const [audit] = await db
    .select({ id: seoAudit.id, finishedAt: seoAudit.finishedAt, createdAt: seoAudit.createdAt })
    .from(seoAudit)
    .where(and(eq(seoAudit.siteId, site.id), auditId ? eq(seoAudit.id, auditId) : eq(seoAudit.status, 'done')))
    .orderBy(desc(seoAudit.createdAt))
    .limit(1)
  if (!audit) return
  const rules = [...AUDIT_RULES].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
  for (const rule of rules) {
    const issues = await db
      .select({ pageUrl: seoIssue.pageUrl, details: seoIssue.details })
      .from(seoIssue)
      .where(and(eq(seoIssue.auditId, audit.id), eq(seoIssue.ruleId, rule.id)))
      .orderBy(asc(seoIssue.pageUrl), asc(seoIssue.id))
    yield issues.map((issue): CsvValue[] => [
      audit.finishedAt ?? audit.createdAt,
      rule.severity,
      rule.title,
      issue.pageUrl ?? 'Whole site',
      rule.guidance,
      Object.keys(issue.details).length ? JSON.stringify(issue.details) : null,
    ])
  }
}

/** Mentions as the page lists them, newest first. */
async function* mentionRows(site: Site, filters: z.infer<typeof mentionFilterSchema>): CsvBatches {
  const conditions: SQL[] = [eq(mention.siteId, site.id)]
  if (filters.status) conditions.push(eq(mention.status, filters.status))
  if (filters.kind) conditions.push(eq(mention.kind, filters.kind))
  if (filters.source) conditions.push(eq(mention.source, filters.source))
  let after: SQL | undefined
  for (;;) {
    const rows = await db
      .select({
        id: mention.id,
        publishedAt: mention.publishedAt,
        source: mention.source,
        kind: mention.kind,
        status: mention.status,
        term: marketingTerm.label,
        title: mention.title,
        excerpt: mention.excerpt,
        author: mention.author,
        score: mention.score,
        url: mention.url,
      })
      .from(mention)
      .leftJoin(marketingTerm, eq(marketingTerm.id, mention.termId))
      .where(and(...conditions, after))
      .orderBy(desc(mention.publishedAt), desc(mention.id))
      .limit(MENTION_BATCH)
    yield rows.map(({ id: _id, ...row }): CsvValue[] => Object.values(row))
    const last = rows.at(-1)
    if (!last || rows.length < MENTION_BATCH) return
    after = or(
      lt(mention.publishedAt, last.publishedAt),
      and(eq(mention.publishedAt, last.publishedAt), lt(mention.id, last.id))
    )
  }
}

function dataset<S extends z.ZodTypeAny>(definition: {
  filters: S
  header: string[]
  rows: (site: Site, filters: z.output<S>) => CsvBatches
}) {
  return definition
}

export const EXPORTS = {
  answers: dataset({
    filters: visibilityFilterSchema,
    header: [
      'Run started',
      'Prompt',
      'Tags',
      'Language',
      'Engine',
      'Sample',
      'Mentioned',
      'Position',
      'Sentiment',
      'Sentiment score',
      'Quote',
      'Competitors named',
      'Sources',
    ],
    rows: answerRows,
  }),
  weekly: dataset({
    filters: visibilityFilterSchema,
    header: [
      'Week of',
      'Product',
      'Type',
      'Answers',
      'Visibility',
      'Average position',
      'Share of voice',
      'Sentiment score',
    ],
    rows: weeklyRows,
  }),
  sources: dataset({
    filters: visibilityFilterSchema,
    header: [
      'Level',
      'Site',
      'Page',
      'Title',
      'Type',
      'Competitor',
      'Answers',
      'Share of answers',
      'Engines',
      'Prompts',
      'Answers that name a competitor and not you',
      'Competitors named there',
    ],
    rows: sourceRows,
  }),
  issues: dataset({
    filters: issueFilterSchema,
    header: ['Audited', 'Severity', 'Issue', 'Page', 'What to do', 'Details'],
    rows: issueRows,
  }),
  mentions: dataset({
    filters: mentionFilterSchema,
    header: ['Published', 'Source', 'Kind', 'Status', 'Term', 'Title', 'Excerpt', 'Author', 'Score', 'URL'],
    rows: mentionRows,
  }),
}

export type ExportName = keyof typeof EXPORTS

export function isExportName(name: string): name is ExportName {
  return Object.hasOwn(EXPORTS, name)
}
