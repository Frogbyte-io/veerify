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
import { filterPrompts, type VisibilityFilterInput } from './filters'
import { buildVisibilitySummary } from './summary'

const FINISHED = ['done', 'partial'] as const
/** Runs in the trend when no time range is chosen. */
const TREND_RUNS = 12
/** Most recent runs one time range adds up (a year of weekly runs and some manual ones). */
export const MAX_RANGE_RUNS = 60

type RunRow = typeof aiVisibilityRun.$inferSelect

export async function loadVisibilityResults(siteId: string, filters: VisibilityFilterInput, requestedRun?: RunRow) {
  const finished: SQL[] = [eq(aiVisibilityRun.siteId, siteId), inArray(aiVisibilityRun.status, [...FINISHED])]
  const range: SQL[] = []
  if (filters.from) range.push(gte(aiVisibilityRun.createdAt, filters.from))
  if (filters.to) range.push(lte(aiVisibilityRun.createdAt, filters.to))
  const ranged = !requestedRun && range.length > 0

  const [listed, allPrompts, brandTerms, providerRows] = await Promise.all([
    requestedRun
      ? [requestedRun]
      : db
          .select()
          .from(aiVisibilityRun)
          .where(and(...finished, ...range))
          .orderBy(desc(aiVisibilityRun.createdAt), desc(aiVisibilityRun.id))
          .limit(ranged ? MAX_RANGE_RUNS + 1 : 1),
    db
      .select({
        id: aiVisibilityPrompt.id,
        text: aiVisibilityPrompt.text,
        tags: aiVisibilityPrompt.tags,
        locale: aiVisibilityPrompt.locale,
      })
      .from(aiVisibilityPrompt)
      .where(eq(aiVisibilityPrompt.siteId, siteId))
      .orderBy(asc(aiVisibilityPrompt.createdAt), asc(aiVisibilityPrompt.id)),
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
  const truncated = listed.length > MAX_RANGE_RUNS
  const runs = listed.slice(0, MAX_RANGE_RUNS)
  const run = runs[0] ?? null
  if (!run) return { run: null, runCount: 0, truncated: false, providers: [], summary: null, trend: [], options }

  // Tag and language belong to the prompt (at most 100 per site), so they narrow the answers by prompt id.
  const prompts = filterPrompts(allPrompts, filters)
  const answerFilters: SQL[] = [eq(aiVisibilityAnswer.status, 'done')]
  if (filters.tag || filters.locale) {
    answerFilters.push(
      inArray(
        aiVisibilityAnswer.promptId,
        prompts.map((prompt) => prompt.id)
      )
    )
  }
  if (filters.provider) answerFilters.push(eq(aiVisibilityAnswer.provider, filters.provider))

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
