/**
 * AI visibility over time and against competitors (#62). Reads the stored answers directly, grouped per run in SQL: a
 * request covers at most 60 runs of one site, all reached through the index on `run_id`, so there is no rollup table.
 */

import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { aiVisibilityAnswer, aiVisibilityPrompt, marketingTerm } from '~/server/database/schema/marketing'
import { filterPrompts, type VisibilityFilterInput } from './filters'
import { answerConditions, selectRuns, sitePrompts } from './results'
import {
  ALL,
  BRAND,
  metricChange,
  TrendTotals,
  weekOf,
  weeksOf,
  type AnsweredCount,
  type MentionCount,
  type TrendRun,
  type TrendSubject,
} from './trend-math'

const DAY_MS = 24 * 60 * 60 * 1000
/** Weeks in the chart when no time range is chosen */
const DEFAULT_WEEKS = 12

export type TrendSplit = 'competitor' | 'provider' | 'tag'

/** The brand first, then the tracked competitors in the order they were added. */
async function loadSubjects(siteId: string): Promise<TrendSubject[]> {
  const terms = await db
    .select({
      id: marketingTerm.id,
      kind: marketingTerm.kind,
      label: marketingTerm.label,
      createdAt: marketingTerm.createdAt,
    })
    .from(marketingTerm)
    .where(and(eq(marketingTerm.siteId, siteId), inArray(marketingTerm.kind, ['brand', 'competitor'])))
    .orderBy(asc(marketingTerm.createdAt), asc(marketingTerm.id))
  const brand = terms.find((term) => term.kind === 'brand')
  return [
    { key: BRAND, label: brand?.label ?? 'Your brand', since: null },
    ...terms
      .filter((term) => term.kind === 'competitor')
      .map((term) => ({ key: term.id, label: term.label, since: term.createdAt })),
  ]
}

/** Counts per run, and per engine or tag when split. An answer counts for every tag of its prompt. */
async function loadTotals(runs: TrendRun[], subjects: TrendSubject[], conditions: SQL[], split: TrendSplit) {
  if (!runs.length) return new TrendTotals(runs, subjects, [], [])
  const answer = aiVisibilityAnswer
  // Added up per prompt first: that is far fewer rows to repeat for every tag
  const group = { competitor: sql`${ALL}::text`, provider: sql`${answer.provider}`, tag: sql`${answer.promptId}` }[
    split
  ]
  const tagged = (counted: SQL, keys: SQL) =>
    split === 'tag'
      ? sql`
          SELECT run_id, tagged.tag AS grp, ${keys} sum(answers)::int AS answers, sum(mentions)::int AS mentions,
            sum(ranked)::int AS ranked, sum(rank_sum)::int AS rank_sum,
            sum(scored)::int AS scored, sum(score_sum)::int AS score_sum
          FROM (${counted}) counted
          JOIN ${aiVisibilityPrompt} ON ${aiVisibilityPrompt.id} = counted.grp
          CROSS JOIN LATERAL unnest(${aiVisibilityPrompt.tags}) AS tagged(tag)
          GROUP BY ${keys} run_id, tagged.tag`
      : counted
  const where = and(
    inArray(
      answer.runId,
      runs.map((run) => run.id)
    ),
    sql`${answer.brandMentioned} IS NOT NULL`,
    ...conditions
  )
  const [brand, competitors] = await Promise.all([
    db.execute(
      tagged(
        sql`
          SELECT ${answer.runId} AS run_id, ${group} AS grp, count(*)::int AS answers,
            count(*) FILTER (WHERE ${answer.brandMentioned})::int AS mentions,
            count(${answer.brandRank})::int AS ranked, coalesce(sum(${answer.brandRank}), 0)::int AS rank_sum,
            count(${answer.sentimentScore})::int AS scored, coalesce(sum(${answer.sentimentScore}), 0)::int AS score_sum
          FROM ${answer}
          WHERE ${where}
          GROUP BY 1, 2`,
        sql``
      )
    ),
    subjects.length > 1
      ? db.execute(
          tagged(
            sql`
              SELECT ${answer.runId} AS run_id, ${group} AS grp, item."termId" AS term_id, item.label,
                count(*)::int AS answers, count(*)::int AS mentions,
                count(item.rank)::int AS ranked, coalesce(sum(item.rank), 0)::int AS rank_sum,
                count(item."sentimentScore")::int AS scored, coalesce(sum(item."sentimentScore"), 0)::int AS score_sum
              FROM ${answer}
              CROSS JOIN LATERAL jsonb_to_recordset(${answer.competitorsMentioned})
                AS item("termId" text, label text, rank int, "sentimentScore" int)
              WHERE ${where}
              GROUP BY 1, 2, 3, 4`,
            sql`term_id, label,`
          )
        )
      : { rows: [] },
  ])

  const counts = (row: Record<string, unknown>, key: string): MentionCount => ({
    runId: row.run_id as string,
    group: row.grp as string,
    key,
    mentions: row.mentions as number,
    ranked: row.ranked as number,
    rankSum: row.rank_sum as number,
    scored: row.scored as number,
    scoreSum: row.score_sum as number,
  })
  const answered: AnsweredCount[] = brand.rows.map((row) => ({
    runId: row.run_id as string,
    group: row.grp as string,
    answers: row.answers as number,
  }))
  const known = new Set(subjects.map((subject) => subject.key))
  // Old answers know a competitor by name only
  const byLabel = new Map(subjects.slice(1).map((subject) => [subject.label, subject.key]))
  const mentions = brand.rows.map((row) => counts(row, BRAND))
  for (const row of competitors.rows) {
    const termId = row.term_id as string | null
    const key = termId && known.has(termId) ? termId : byLabel.get(row.label as string)
    // Competitors that are no longer tracked count for nobody
    if (key) mentions.push(counts(row, key))
  }
  return new TrendTotals(runs, subjects, answered, mentions)
}

async function trendRuns(siteId: string, filters: VisibilityFilterInput) {
  if (filters.from || filters.to) return selectRuns(siteId, filters)
  const latest = (await selectRuns(siteId, {})).runs[0]
  if (!latest) return { runs: [], truncated: false }
  const from = new Date(Date.parse(weekOf(latest.createdAt)) - (DEFAULT_WEEKS - 1) * 7 * DAY_MS)
  return selectRuns(siteId, { from })
}

export async function loadVisibilityTrends(
  siteId: string,
  filters: VisibilityFilterInput,
  options: { split: TrendSplit; subject?: string }
) {
  const [{ runs, truncated }, prompts, subjects] = await Promise.all([
    trendRuns(siteId, filters),
    sitePrompts(siteId),
    loadSubjects(siteId),
  ])
  const subject = subjects.find((item) => item.key === options.subject) ?? subjects[0]!
  const conditions = answerConditions(filters, filterPrompts(prompts, filters))
  const totals = await loadTotals(runs, subjects, conditions, options.split)
  const weeks = weeksOf(runs)
  const lines =
    options.split === 'competitor'
      ? subjects.map((item) => ({ key: item.key, label: item.label, subject: item.key, group: ALL }))
      : totals.groups.sort().map((group) => ({ key: group, label: group, subject: subject.key, group }))
  return {
    split: options.split,
    subject: subject.key,
    subjects: subjects.map(({ key, label }) => ({ key, label })),
    weeks,
    runCount: runs.length,
    truncated,
    series: lines.map((line) => ({
      key: line.key,
      label: line.label,
      total: totals.metrics(runs, line.subject, line.group),
      points: totals.weekly(runs, weeks, line.subject, line.group),
    })),
  }
}

/** The runs before the shown ones: the previous run, or a time range of the same length just before. */
async function previousRuns(siteId: string, filters: VisibilityFilterInput, shown: TrendRun[], now: Date) {
  if (!filters.from && !filters.to) {
    const latest = shown[0]
    if (!latest) return []
    const { runs } = await selectRuns(siteId, { to: latest.createdAt }, 2)
    return runs.filter((run) => run.id !== latest.id).slice(0, 1)
  }
  // Without a start there is nothing before it
  if (!filters.from) return []
  const end = filters.from.getTime() - 1
  const length = (filters.to ?? now).getTime() - filters.from.getTime()
  if (length <= 0) return []
  return (await selectRuns(siteId, { from: new Date(end - length), to: new Date(end) })).runs
}

export async function loadVisibilityBenchmark(siteId: string, filters: VisibilityFilterInput, now = new Date()) {
  const [{ runs, truncated, ranged }, prompts, subjects] = await Promise.all([
    selectRuns(siteId, filters),
    sitePrompts(siteId),
    loadSubjects(siteId),
  ])
  const before = await previousRuns(siteId, filters, runs, now)
  const conditions = answerConditions(filters, filterPrompts(prompts, filters))
  const totals = await loadTotals([...runs, ...before], subjects, conditions, 'competitor')
  const period = (items: TrendRun[]) =>
    items.length ? { from: items.at(-1)!.createdAt, to: items[0]!.createdAt, runCount: items.length } : null
  return {
    ranged,
    truncated,
    period: period(runs),
    previousPeriod: period(before),
    rows: subjects.map((subject) => {
      const current = totals.metrics(runs, subject.key)
      const previous = totals.metrics(before, subject.key)
      return {
        key: subject.key,
        label: subject.label,
        isBrand: subject.key === BRAND,
        current,
        previous,
        change: metricChange(current, previous),
      }
    }),
  }
}
