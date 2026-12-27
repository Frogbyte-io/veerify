/** Reads what the recommendation rules look at. */

import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  aiVisibilityAnswer,
  gscConnection,
  gscQueryStat,
  launchKitItem,
  mention,
  seoAudit,
  seoIssue,
} from '~/server/database/schema/marketing'
import { loadVisibilityResults, loadVisibilitySources } from '~/server/services/marketing/visibility/results'
import type { AuditInput, OpportunityInput, RecommendationInputs, SearchInput, VisibilityInput } from './rules'

const DAY_MS = 24 * 60 * 60 * 1000
/** Older threads are not worth a reply */
const OPPORTUNITY_DAYS = 30
/** Search Console figures older than this are from a sync that stopped */
const SEARCH_MAX_AGE_DAYS = 35
const AUDIT_RULES_USED = [
  'robots-blocks-search-crawler',
  'robots-blocks-ai-crawler',
  'llms-txt-missing',
  'llms-txt-invalid',
  'structured-data-missing',
  'json-ld-invalid',
]

async function loadVisibility(site: { id: string; origin: string }): Promise<VisibilityInput | null> {
  const results = await loadVisibilityResults(site.id, {})
  if (!results.run || !results.summary) return null
  const { run, summary } = results
  const [sources, sentiments] = await Promise.all([
    loadVisibilitySources(site, {}),
    db
      .select({ sentiment: aiVisibilityAnswer.brandSentiment, total: sql<number>`count(*)`.mapWith(Number) })
      .from(aiVisibilityAnswer)
      .where(
        and(
          eq(aiVisibilityAnswer.runId, run.id),
          eq(aiVisibilityAnswer.status, 'done'),
          eq(aiVisibilityAnswer.brandMentioned, true),
          inArray(aiVisibilityAnswer.brandSentiment, ['positive', 'neutral', 'negative'])
        )
      )
      .groupBy(aiVisibilityAnswer.brandSentiment),
  ])
  const questions = new Map(sources.prompts.map((prompt) => [prompt.id, prompt.text]))
  return {
    at: run.finishedAt ?? run.createdAt,
    answers: summary.overall.total,
    mentioned: summary.overall.mentioned,
    averageRank: summary.averageRank,
    sentiment: {
      negative: sentiments.find((row) => row.sentiment === 'negative')?.total ?? 0,
      rated: sentiments.reduce((total, row) => total + row.total, 0),
    },
    // The brand is always the first row
    competitors: summary.shareOfVoice
      .slice(1)
      .map((row) => ({ label: row.label, answers: row.mentions }))
      .sort((a, b) => b.answers - a.answers || a.label.localeCompare(b.label)),
    gaps: sources.gaps,
    domains: sources.domains,
    competitorPrompts: sources.own.competitorPrompts.flatMap((row) => {
      const text = questions.get(row.promptId)
      return text
        ? [{ promptId: row.promptId, text, answers: row.answers, competitor: row.pages[0]?.competitor ?? null }]
        : []
    }),
  }
}

async function loadAudit(siteId: string): Promise<AuditInput | null> {
  const [audit] = await db
    .select({
      id: seoAudit.id,
      pages: seoAudit.pagesFetched,
      finishedAt: seoAudit.finishedAt,
      createdAt: seoAudit.createdAt,
    })
    .from(seoAudit)
    .where(and(eq(seoAudit.siteId, siteId), eq(seoAudit.status, 'done')))
    .orderBy(desc(seoAudit.createdAt), desc(seoAudit.id))
    .limit(1)
  if (!audit) return null
  const issues = await db
    .select({ ruleId: seoIssue.ruleId, pageUrl: seoIssue.pageUrl, details: seoIssue.details })
    .from(seoIssue)
    .where(and(eq(seoIssue.auditId, audit.id), inArray(seoIssue.ruleId, AUDIT_RULES_USED)))
  return { at: audit.finishedAt ?? audit.createdAt, pages: audit.pages, issues }
}

async function loadSearch(siteId: string, now: Date): Promise<SearchInput | null> {
  const oldest = new Date(now.getTime() - SEARCH_MAX_AGE_DAYS * DAY_MS).toISOString().slice(0, 10)
  const [snapshot] = await db
    .select({ periodEnd: gscQueryStat.periodEnd })
    .from(gscQueryStat)
    .innerJoin(gscConnection, eq(gscConnection.siteId, gscQueryStat.siteId))
    .where(and(eq(gscQueryStat.siteId, siteId), gte(gscQueryStat.periodEnd, oldest)))
    .orderBy(desc(gscQueryStat.periodEnd))
    .limit(1)
  if (!snapshot) return null
  const queries = await db
    .select({
      query: gscQueryStat.query,
      clicks: gscQueryStat.clicks,
      impressions: gscQueryStat.impressions,
      ctr: gscQueryStat.ctr,
      position: gscQueryStat.position,
    })
    .from(gscQueryStat)
    .where(and(eq(gscQueryStat.siteId, siteId), eq(gscQueryStat.periodEnd, snapshot.periodEnd)))
  return { at: new Date(`${snapshot.periodEnd}T00:00:00Z`), queries }
}

async function loadOpportunities(siteId: string, now: Date): Promise<OpportunityInput> {
  const rows = await db
    .select({
      source: mention.source,
      total: sql<number>`count(*)`.mapWith(Number),
      newestAt: sql<Date>`max(${mention.createdAt})`.mapWith(mention.createdAt),
    })
    .from(mention)
    .where(
      and(
        eq(mention.siteId, siteId),
        eq(mention.kind, 'opportunity'),
        eq(mention.status, 'new'),
        gte(mention.publishedAt, new Date(now.getTime() - OPPORTUNITY_DAYS * DAY_MS))
      )
    )
    .groupBy(mention.source)
  const newest = rows.map((row) => row.newestAt.getTime())
  return {
    total: rows.reduce((total, row) => total + row.total, 0),
    newestAt: newest.length ? new Date(Math.max(...newest)) : null,
    bySource: rows
      .map(({ source, total }) => ({ source, total }))
      .sort((a, b) => b.total - a.total || a.source.localeCompare(b.source)),
  }
}

export async function loadRecommendationInputs(
  site: { id: string; origin: string; projectId: string },
  now: Date
): Promise<RecommendationInputs> {
  const [visibility, audit, search, opportunities, launchRows] = await Promise.all([
    loadVisibility(site),
    loadAudit(site.id),
    loadSearch(site.id, now),
    loadOpportunities(site.id, now),
    db
      .select({ directoryId: launchKitItem.directoryId, status: launchKitItem.status })
      .from(launchKitItem)
      .where(eq(launchKitItem.projectId, site.projectId)),
  ])
  return {
    visibility,
    audit,
    search,
    opportunities,
    launchKit: Object.fromEntries(launchRows.map((row) => [row.directoryId, row.status])),
  }
}
