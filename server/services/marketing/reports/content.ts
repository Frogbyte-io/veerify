/**
 * What a report says (#64), for the email and the shared page. Outsiders read it: nothing in here may name a person of
 * the workspace, an email address or a provider key, or link into the dashboard.
 */

import { and, count, desc, eq, gte, isNotNull, lt, sql } from 'drizzle-orm'
import { formatMetric, metricChangeLabel, TREND_METRICS, type MetricChange } from '~/lib/visibility-trends'
import { db } from '~/server/database/drizzle'
import {
  marketingRecommendation,
  mention,
  seoAudit,
  seoIssue,
  type MentionKind,
} from '~/server/database/schema/marketing'
import { AUDIT_RULES } from '~/server/services/marketing/audit/rules'
import {
  groupRecommendations,
  serializeRecommendation,
  type RecommendationSite,
} from '~/server/services/marketing/recommendations/store'
import { loadVisibilityBenchmark, loadVisibilityTrends } from '~/server/services/marketing/visibility/trends'
import { SOCIAL_SOURCES } from '~/server/services/social-sources'
import type { ReportPeriod } from './period'

const DAY_MS = 24 * 60 * 60 * 1000
const TOP_MENTIONS = 5
const TOP_ISSUES = 5
const SEVERITIES = ['error', 'warning', 'notice']
/** Days the shared page looks back */
export const SHARED_REPORT_DAYS = 30

export interface ReportFigure {
  id: string
  label: string
  value: string
  /** Null when there is nothing to compare with */
  change: MetricChange | null
}

function countChange(now: number, before: number, lowerIsBetter: boolean | null): MetricChange {
  if (now === before) return { text: 'No change', direction: 'same' }
  const text = `${now > before ? '+' : '−'}${Math.abs(now - before)}`
  if (lowerIsBetter === null) return { text, direction: 'same' }
  return { text, direction: now < before === lowerIsBetter ? 'better' : 'worse' }
}

async function loadMentions(siteId: string, { from, to }: ReportPeriod) {
  const found = (start: Date, end: Date) =>
    and(eq(mention.siteId, siteId), gte(mention.createdAt, start), lt(mention.createdAt, end))
  const before = new Date(from.getTime() - (to.getTime() - from.getTime()))
  const [kinds, [previous], items] = await Promise.all([
    db.select({ kind: mention.kind, total: count() }).from(mention).where(found(from, to)).groupBy(mention.kind),
    db.select({ total: count() }).from(mention).where(found(before, from)),
    db
      .select({
        source: mention.source,
        kind: mention.kind,
        title: mention.title,
        excerpt: mention.excerpt,
        url: mention.url,
      })
      .from(mention)
      // What the team dismissed is noise
      .where(and(found(from, to), sql`${mention.status} <> 'dismissed'`))
      .orderBy(sql`${mention.score} desc nulls last`, desc(mention.publishedAt), desc(mention.id))
      .limit(TOP_MENTIONS),
  ])
  const counts: Record<MentionKind, number> = { mention: 0, competitor: 0, opportunity: 0 }
  for (const row of kinds) counts[row.kind] = row.total
  return {
    total: counts.mention + counts.competitor + counts.opportunity,
    previousTotal: previous?.total ?? 0,
    counts,
    items: items.map(({ source, ...item }) => ({
      ...item,
      sourceLabel: SOCIAL_SOURCES.find((entry) => entry.id === source)?.label ?? source,
    })),
  }
}

/** The latest audit up to the end of the period, and what it found that the last one before the period had not. */
async function loadAudit(siteId: string, { from, to }: ReportPeriod) {
  const finished = and(eq(seoAudit.siteId, siteId), eq(seoAudit.status, 'done'), isNotNull(seoAudit.score))
  const latestBefore = async (end: Date, mode?: 'basic' | 'full') => {
    const [row] = await db
      .select({ id: seoAudit.id, score: seoAudit.score, mode: seoAudit.mode, createdAt: seoAudit.createdAt })
      .from(seoAudit)
      .where(and(finished, lt(seoAudit.createdAt, end), mode ? eq(seoAudit.mode, mode) : undefined))
      .orderBy(desc(seoAudit.createdAt))
      .limit(1)
    return row ?? null
  }
  const audit = await latestBefore(to)
  if (!audit) return null
  // A basic audit reads one page and a full one many, so only audits of the same kind compare
  const previous = audit.createdAt >= from ? await latestBefore(from, audit.mode) : null
  if (!previous) return { score: audit.score!, previousScore: null, newIssues: [] }

  const rows = await db.execute<{ rule_id: string; total: number }>(sql`
    SELECT found.rule_id, count(*)::int AS total
    FROM ${seoIssue} found
    WHERE found.audit_id = ${audit.id}
      AND NOT EXISTS (
        SELECT 1 FROM ${seoIssue} known
        WHERE known.audit_id = ${previous.id} AND known.rule_id = found.rule_id
          AND known.page_url IS NOT DISTINCT FROM found.page_url
      )
    GROUP BY found.rule_id`)
  const totals = new Map(rows.rows.map((row) => [row.rule_id, Number(row.total)]))
  const newIssues = AUDIT_RULES.filter((rule) => totals.has(rule.id))
    .map(({ id, title, severity, scope }) => ({
      title,
      severity,
      /** Null for an issue of the whole site */
      pages: scope === 'site' ? null : totals.get(id)!,
    }))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || (b.pages ?? 0) - (a.pages ?? 0))
  return { score: audit.score!, previousScore: previous.score, newIssues }
}

/** This week's recommended actions as they are stored; whoever sends a report brings them up to date first. */
async function loadActions(siteId: string, now: Date) {
  const rows = await db.select().from(marketingRecommendation).where(eq(marketingRecommendation.siteId, siteId))
  return groupRecommendations(rows, now)
    .week.map(serializeRecommendation)
    .map(({ title, evidence }) => ({ title, evidence }))
}

type Benchmark = Awaited<ReturnType<typeof loadVisibilityBenchmark>>

const visibilityFigures = (row: Benchmark['rows'][number]): ReportFigure[] =>
  TREND_METRICS.map(({ id, label }) => ({
    id,
    label,
    value: formatMetric(id, row.current?.[id]),
    change: metricChangeLabel(id, row.change[id]),
  }))

export async function loadMarketingReport(site: Pick<RecommendationSite, 'id'>, period: ReportPeriod, now: Date) {
  const [benchmark, audit, mentions, actions] = await Promise.all([
    loadVisibilityBenchmark(site.id, { from: period.from, to: new Date(period.to.getTime() - 1) }, now),
    loadAudit(site.id, period),
    loadMentions(site.id, period),
    loadActions(site.id, now),
  ])
  const brand = benchmark.rows.find((row) => row.isBrand)!
  const measured = Boolean(brand.current)
  const figures: ReportFigure[] = measured ? visibilityFigures(brand) : []
  if (audit) {
    figures.push({
      id: 'auditScore',
      label: 'Site audit score',
      value: `${audit.score}`,
      change: audit.previousScore === null ? null : countChange(audit.score, audit.previousScore, false),
    })
  }
  figures.push({
    id: 'mentions',
    label: 'New mentions',
    value: `${mentions.total}`,
    change: countChange(mentions.total, mentions.previousTotal, null),
  })
  const newIssues = audit?.newIssues ?? []
  return {
    from: period.from,
    /** The last day of the report */
    to: new Date(period.to.getTime() - 1),
    figures,
    actions,
    mentions: { total: mentions.total, counts: mentions.counts, items: mentions.items },
    issues: { total: newIssues.length, items: newIssues.slice(0, TOP_ISSUES) },
    /** Nothing happened and nothing was measured */
    isEmpty: !measured && !audit && !mentions.total && !actions.length,
    benchmark: benchmark.rows
      .map((row) => ({
        label: row.label,
        isBrand: row.isBrand,
        visibility: row.current?.visibility ?? -1,
        figures: visibilityFigures(row),
      }))
      .sort((a, b) => Number(b.isBrand) - Number(a.isBrand) || b.visibility - a.visibility)
      .map(({ visibility: _order, ...row }) => row),
  }
}

export type MarketingReport = Awaited<ReturnType<typeof loadMarketingReport>>

/** The report of the last 30 days with the weekly figures, for the page behind a share link. */
export async function loadSharedReport(site: Pick<RecommendationSite, 'id'>, now: Date) {
  const period = { from: new Date(now.getTime() - SHARED_REPORT_DAYS * DAY_MS), to: now }
  const [report, trends] = await Promise.all([
    loadMarketingReport(site, period, now),
    loadVisibilityTrends(site.id, {}, { split: 'competitor' }),
  ])
  return {
    ...report,
    trend: {
      weeks: trends.weeks,
      // Term ids stay inside
      series: trends.series.map((series, index) => ({
        key: String(index),
        label: series.label,
        total: series.total && { visibility: series.total.visibility },
        points: series.points.map(
          (point) =>
            point && {
              visibility: point.visibility,
              position: point.position,
              shareOfVoice: point.shareOfVoice,
              sentiment: point.sentiment,
            }
        ),
      })),
    },
  }
}
