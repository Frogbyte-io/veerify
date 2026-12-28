/** AI visibility prompts from the site's own Search Console queries (#63). The rules are in `search-prompts.ts`. */

import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { aiVisibilityPrompt, gscQueryStat, marketingTerm } from '~/server/database/schema/marketing'
import { callOrgLlm } from '~/server/services/marketing/llm-call'
import { findGscConnection, isGscConfigured } from '~/server/services/marketing/search/connection'
import { QUERY_ROW_LIMIT } from '~/server/services/marketing/search/sync'
import {
  applyWording,
  MIN_IMPRESSIONS,
  REWORD_SCHEMA,
  REWORD_SYSTEM,
  rewordInput,
  searchSuggestions,
  siteName,
  type SearchQuery,
} from './search-prompts'

const columns = {
  query: gscQueryStat.query,
  impressions: gscQueryStat.impressions,
  clicks: gscQueryStat.clicks,
  position: gscQueryStat.position,
}

/** Last day of the latest synced 28 days. */
async function latestPeriod(siteId: string): Promise<string | null> {
  const [row] = await db
    .select({ periodEnd: gscQueryStat.periodEnd })
    .from(gscQueryStat)
    .where(eq(gscQueryStat.siteId, siteId))
    .orderBy(desc(gscQueryStat.periodEnd))
    .limit(1)
  return row?.periodEnd ?? null
}

/** The latest figures of these queries. */
export async function loadSearchStats(siteId: string, queries: string[]): Promise<SearchQuery[]> {
  if (!queries.length) return []
  const periodEnd = await latestPeriod(siteId)
  if (!periodEnd) return []
  return db
    .select(columns)
    .from(gscQueryStat)
    .where(
      and(eq(gscQueryStat.siteId, siteId), eq(gscQueryStat.periodEnd, periodEnd), inArray(gscQueryStat.query, queries))
    )
}

/**
 * `unavailable`: this server has no Google sign-in for Search Console. `not_connected`: no connection, or no property
 * chosen. `no_data`: connected, nothing synced yet. Queries of a connection that broke stay usable.
 */
export type SearchSuggestionStatus = 'unavailable' | 'not_connected' | 'no_data' | 'ready'

interface Site {
  id: string
  origin: string
}

async function loadSuggestions(site: Site) {
  const [connection, periodEnd, terms, prompts] = await Promise.all([
    findGscConnection(site.id),
    latestPeriod(site.id),
    db
      .select({ kind: marketingTerm.kind, label: marketingTerm.label, aliases: marketingTerm.aliases })
      .from(marketingTerm)
      .where(eq(marketingTerm.siteId, site.id)),
    db
      .select({ text: aiVisibilityPrompt.text, sourceQuery: aiVisibilityPrompt.sourceQuery })
      .from(aiVisibilityPrompt)
      .where(eq(aiVisibilityPrompt.siteId, site.id)),
  ])
  const brandNames = [
    siteName(site.origin),
    ...terms.filter((term) => term.kind === 'brand').flatMap((term) => [term.label, ...term.aliases]),
  ]
  if (!connection || !periodEnd) {
    const status: SearchSuggestionStatus = connection
      ? connection.status === 'needs_property'
        ? 'not_connected'
        : 'no_data'
      : isGscConfigured()
        ? 'not_connected'
        : 'unavailable'
    return { status, periodEnd: null, suggestions: [], brandNames }
  }
  const queries = await db
    .select(columns)
    .from(gscQueryStat)
    .where(
      and(
        eq(gscQueryStat.siteId, site.id),
        eq(gscQueryStat.periodEnd, periodEnd),
        gte(gscQueryStat.impressions, MIN_IMPRESSIONS)
      )
    )
    .limit(QUERY_ROW_LIMIT)
  const suggestions = searchSuggestions(queries, {
    brandNames,
    competitorNames: terms.filter((term) => term.kind === 'competitor').map((term) => term.label),
    prompts,
  })
  return { status: 'ready' as SearchSuggestionStatus, periodEnd, suggestions, brandNames }
}

export async function loadSearchSuggestions(site: Site) {
  const { status, periodEnd, suggestions } = await loadSuggestions(site)
  return { status, periodEnd, suggestions }
}

/**
 * The same suggestions in the words of the workspace's own AI provider. Only someone's click gets here: it sends the
 * suggested search terms to that provider, never their figures. Never log the terms.
 */
export async function rewordSearchSuggestions(site: Site, organizationId: string) {
  const { status, periodEnd, suggestions, brandNames } = await loadSuggestions(site)
  if (!suggestions.length) return { status, periodEnd, suggestions }
  const result = await callOrgLlm<{ questions?: unknown }>(
    organizationId,
    {
      system: REWORD_SYSTEM,
      input: rewordInput(suggestions),
      schema: REWORD_SCHEMA,
      schemaName: 'search_questions',
    },
    {
      noKey: 'Add a valid Anthropic, OpenAI, Gemini or Perplexity API key to improve the wording',
      upstream: 'The AI provider could not improve the wording. Try again',
    }
  )
  return { status, periodEnd, suggestions: applyWording(suggestions, result.data?.questions, brandNames) }
}
