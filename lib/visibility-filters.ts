/**
 * Filters of the AI visibility results (#59) in the address: tag, engine, language and time range. No range means the
 * latest finished run. Unknown values are ignored and other parameters are kept.
 */

import { isPromptLocale, normalizeTag } from '~/lib/visibility-prompts'

type Query = Record<string, unknown>

export const VISIBILITY_ENGINES = [
  { id: 'anthropic', label: 'Claude' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'perplexity', label: 'Perplexity' },
] as const

export function engineLabel(id: string): string {
  return VISIBILITY_ENGINES.find((engine) => engine.id === id)?.label ?? id
}

export const VISIBILITY_RANGES = [
  { id: 'latest', label: 'Latest run', days: 0 },
  { id: '30d', label: 'Last 30 days', days: 30 },
  { id: '90d', label: 'Last 90 days', days: 90 },
  { id: '365d', label: 'Last 12 months', days: 365 },
  { id: 'custom', label: 'Custom dates', days: 0 },
] as const

export type VisibilityRange = (typeof VISIBILITY_RANGES)[number]['id']

export interface VisibilityFilters {
  tag: string
  provider: string
  locale: string
  range: VisibilityRange
  /** `YYYY-MM-DD`, only with `range: 'custom'`; `to` is included */
  from: string
  to: string
}

export const DEFAULT_VISIBILITY_FILTERS: Readonly<VisibilityFilters> = {
  tag: '',
  provider: '',
  locale: '',
  range: 'latest',
  from: '',
  to: '',
}

function text(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value
  return typeof first === 'string' ? first.trim() : ''
}

/** A real calendar day as `YYYY-MM-DD`, else ''. */
export function dayParam(value: unknown): string {
  const day = text(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return ''
  const date = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day) ? day : ''
}

export function readVisibilityFilters(query: Query): VisibilityFilters {
  const provider = text(query.engine)
  const locale = text(query.lang)
  const range = text(query.range)
  const from = dayParam(query.from)
  const to = dayParam(query.to)
  const custom = range === 'custom' || (!range && Boolean(from || to))
  return {
    tag: normalizeTag(text(query.tag)),
    provider: VISIBILITY_ENGINES.some((engine) => engine.id === provider) ? provider : '',
    locale: isPromptLocale(locale) ? locale : '',
    range: custom
      ? 'custom'
      : (VISIBILITY_RANGES.find((item) => item.id === range)?.id ?? DEFAULT_VISIBILITY_FILTERS.range),
    from: custom ? from : '',
    to: custom ? to : '',
  }
}

/** `query` with the filters set; defaults are left out. */
export function visibilityFiltersQuery(query: Query, filters: VisibilityFilters): Query {
  const custom = filters.range === 'custom'
  const params: Record<string, string> = {
    tag: filters.tag,
    engine: filters.provider,
    lang: filters.locale,
    range: filters.range === 'latest' ? '' : filters.range,
    from: custom ? filters.from : '',
    to: custom ? filters.to : '',
  }
  const others = Object.entries(query).filter(([key]) => !Object.hasOwn(params, key))
  return Object.fromEntries([...others, ...Object.entries(params).filter(([, value]) => value)])
}

export function hasVisibilityFilters(filters: VisibilityFilters): boolean {
  return Object.keys(visibilityFiltersQuery({}, filters)).length > 0
}

/** What the API gets. Custom days are the viewer's own days, sent as exact times. */
export function visibilityApiQuery(filters: VisibilityFilters, now = new Date()): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters.tag) params.tag = filters.tag
  if (filters.provider) params.provider = filters.provider
  if (filters.locale) params.locale = filters.locale
  if (filters.range === 'custom') {
    if (filters.from) params.from = new Date(`${filters.from}T00:00:00`).toISOString()
    if (filters.to) params.to = new Date(`${filters.to}T23:59:59.999`).toISOString()
  } else {
    const days = VISIBILITY_RANGES.find((item) => item.id === filters.range)?.days ?? 0
    if (days) params.from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
  }
  return params
}
