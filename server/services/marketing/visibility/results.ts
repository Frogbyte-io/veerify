/** Loads the AI visibility results of a site: its latest finished run, or every finished run in a time range (#59). */

import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingTerm,
} from '~/server/database/schema/marketing'
import { countTags } from '~/lib/visibility-prompts'
import { bareHost } from '~/server/services/marketing/competitors/hosts'
import { filterPrompts, type VisibilityFilterInput } from './filters'
import { SourceCollector } from './sources'
import { buildVisibilitySummary } from './summary'

const FINISHED = ['done', 'partial'] as const
/** Runs in the trend when no time range is chosen. */
const TREND_RUNS = 12
/** Most recent runs one time range adds up (a year of weekly runs and some manual ones). */
export const MAX_RANGE_RUNS = 60

type RunRow = typeof aiVisibilityRun.$inferSelect

/** The finished runs the filters are about, newest first: the latest one, or those in the time range. */
export async function selectRuns(siteId: string, filters: VisibilityFilterInput, limit?: number) {
  const conditions = finishedRuns(siteId)
  if (filters.from) conditions.push(gte(aiVisibilityRun.createdAt, filters.from))
  if (filters.to) conditions.push(lte(aiVisibilityRun.createdAt, filters.to))
  const ranged = Boolean(filters.from || filters.to)
  const rows = await db
    .select()
    .from(aiVisibilityRun)
    .where(and(...conditions))
    .orderBy(desc(aiVisibilityRun.createdAt), desc(aiVisibilityRun.id))
    .limit(limit ?? (ranged ? MAX_RANGE_RUNS + 1 : 1))
  return { runs: rows.slice(0, MAX_RANGE_RUNS), truncated: rows.length > MAX_RANGE_RUNS, ranged }
}

function finishedRuns(siteId: string): SQL[] {
  return [eq(aiVisibilityRun.siteId, siteId), inArray(aiVisibilityRun.status, [...FINISHED])]
}

export function sitePrompts(siteId: string) {
  return db
    .select({
      id: aiVisibilityPrompt.id,
      text: aiVisibilityPrompt.text,
      tags: aiVisibilityPrompt.tags,
      locale: aiVisibilityPrompt.locale,
    })
    .from(aiVisibilityPrompt)
    .where(eq(aiVisibilityPrompt.siteId, siteId))
    .orderBy(asc(aiVisibilityPrompt.createdAt), asc(aiVisibilityPrompt.id))
}

/** Tag and language belong to the prompt (at most 100 per site), so they narrow the answers by prompt id. */
export function answerConditions(filters: VisibilityFilterInput, prompts: { id: string }[]): SQL[] {
  const conditions: SQL[] = [eq(aiVisibilityAnswer.status, 'done')]
  if (filters.tag || filters.locale) {
    conditions.push(
      inArray(
        aiVisibilityAnswer.promptId,
        prompts.map((prompt) => prompt.id)
      )
    )
  }
  if (filters.provider) conditions.push(eq(aiVisibilityAnswer.provider, filters.provider))
  return conditions
}

export async function loadVisibilityResults(siteId: string, filters: VisibilityFilterInput, requestedRun?: RunRow) {
  const finished = finishedRuns(siteId)
  const [selection, allPrompts, brandTerms, providerRows] = await Promise.all([
    requestedRun ? { runs: [requestedRun], truncated: false, ranged: false } : selectRuns(siteId, filters),
    sitePrompts(siteId),
    db
      .select({ label: marketingTerm.label })
      .from(marketingTerm)
      .where(and(eq(marketingTerm.siteId, siteId), eq(marketingTerm.kind, 'brand')))
      .orderBy(asc(marketingTerm.createdAt), asc(marketingTerm.id))
      .limit(1),
    db
      .selectDistinct({ provider: sql<string>`unnest(${aiVisibilityRun.providers})` })
      .from(aiVisibilityRun)
      .where(and(...finished)),
  ])

  const options = {
    tags: countTags(allPrompts).map((tag) => tag.name),
    locales: [...new Set(allPrompts.map((prompt) => prompt.locale))].sort(),
    providers: providerRows.map((row) => row.provider).sort(),
  }
  const { runs, truncated, ranged } = selection
  const run = runs[0] ?? null
  if (!run) return { run: null, runCount: 0, truncated: false, providers: [], summary: null, trend: [], options }

  const prompts = filterPrompts(allPrompts, filters)
  const answerFilters = answerConditions(filters, prompts)
  const runIds = runs.map((item) => item.id)
  const [rows, trendRows] = await Promise.all([
    db
      .select({
        runId: aiVisibilityAnswer.runId,
        promptId: aiVisibilityAnswer.promptId,
        provider: aiVisibilityAnswer.provider,
        brandMentioned: aiVisibilityAnswer.brandMentioned,
        brandRank: aiVisibilityAnswer.brandRank,
        competitorsMentioned: aiVisibilityAnswer.competitorsMentioned,
        citationDomains: aiVisibilityAnswer.citationDomains,
      })
      .from(aiVisibilityAnswer)
      .where(and(inArray(aiVisibilityAnswer.runId, runIds), ...answerFilters)),
    db
      .select({
        runId: aiVisibilityRun.id,
        createdAt: aiVisibilityRun.createdAt,
        finishedAt: aiVisibilityRun.finishedAt,
        mentioned: sql<number>`count(*) filter (where ${aiVisibilityAnswer.brandMentioned} = true)`.mapWith(Number),
        total: sql<number>`count(*) filter (where ${aiVisibilityAnswer.brandMentioned} is not null)`.mapWith(Number),
      })
      .from(aiVisibilityRun)
      .innerJoin(aiVisibilityAnswer, eq(aiVisibilityAnswer.runId, aiVisibilityRun.id))
      .where(and(...finished, ...(ranged ? [inArray(aiVisibilityRun.id, runIds)] : []), ...answerFilters))
      .groupBy(aiVisibilityRun.id)
      .orderBy(desc(aiVisibilityRun.createdAt), desc(aiVisibilityRun.id))
      .limit(ranged ? MAX_RANGE_RUNS : TREND_RUNS),
  ])

  const providers = [...new Set(runs.flatMap((item) => item.providers))].filter(
    (provider) => !filters.provider || provider === filters.provider
  )

  // The newest run that answered each prompt, for opening its answers. `runs` is newest first.
  const age = new Map(runIds.map((id, index) => [id, index]))
  const newestRun = new Map<string, string>()
  for (const row of rows) {
    const known = newestRun.get(row.promptId)
    if (!known || age.get(row.runId)! < age.get(known)!) newestRun.set(row.promptId, row.runId)
  }

  const summary = buildVisibilitySummary(rows, {
    brandLabel: brandTerms[0]?.label ?? '',
    prompts: prompts.filter((prompt) => newestRun.has(prompt.id)),
    providers,
  })

  return {
    run,
    runCount: runs.length,
    truncated,
    providers,
    summary: {
      ...summary,
      prompts: summary.prompts.map((row) => ({
        ...row,
        tags: allPrompts.find((prompt) => prompt.id === row.promptId)?.tags ?? [],
        latestRunId: newestRun.get(row.promptId)!,
      })),
    },
    trend: trendRows
      .map((row) => ({
        runId: row.runId,
        at: row.finishedAt ?? row.createdAt,
        mentioned: row.mentioned,
        total: row.total,
        rate: row.total === 0 ? 0 : row.mentioned / row.total,
      }))
      .reverse(),
    options,
  }
}

/** Runs read at once: citations are large, so a long time range is added up piece by piece. */
const SOURCE_RUN_BATCH = 5

/** The sources cited in the same answers `loadVisibilityResults` shows (#60). */
export async function loadVisibilitySources(
  site: { id: string; origin: string },
  filters: VisibilityFilterInput,
  options: { limit?: number } = {}
) {
  const [selection, allPrompts, competitors] = await Promise.all([
    selectRuns(site.id, filters),
    sitePrompts(site.id),
    db
      .select({ label: marketingTerm.label, domain: marketingTerm.competitorDomain })
      .from(marketingTerm)
      .where(and(eq(marketingTerm.siteId, site.id), eq(marketingTerm.kind, 'competitor')))
      .orderBy(asc(marketingTerm.createdAt), asc(marketingTerm.id)),
  ])
  const collector = new SourceCollector({ ownHost: bareHost(new URL(site.origin).hostname), competitors })
  const conditions = answerConditions(filters, filterPrompts(allPrompts, filters))
  const runIds = selection.runs.map((run) => run.id)
  const answered = new Set<string>()

  for (let start = 0; start < runIds.length; start += SOURCE_RUN_BATCH) {
    const rows = await db
      .select({
        promptId: aiVisibilityAnswer.promptId,
        provider: aiVisibilityAnswer.provider,
        brandMentioned: aiVisibilityAnswer.brandMentioned,
        competitorsMentioned: aiVisibilityAnswer.competitorsMentioned,
        citations: aiVisibilityAnswer.citations,
      })
      .from(aiVisibilityAnswer)
      .where(and(inArray(aiVisibilityAnswer.runId, runIds.slice(start, start + SOURCE_RUN_BATCH)), ...conditions))
    for (const row of rows) {
      collector.add(row)
      answered.add(row.promptId)
    }
  }

  return {
    runCount: runIds.length,
    truncated: selection.truncated,
    competitorCount: competitors.length,
    prompts: allPrompts.filter((prompt) => answered.has(prompt.id)).map(({ id, text }) => ({ id, text })),
    ...collector.result(options.limit),
  }
}
