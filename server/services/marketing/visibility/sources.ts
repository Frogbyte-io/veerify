/** Which sources AI engines cite, and where competitors are named but the brand is not (#60). Pure. */

import { LAUNCH_DIRECTORIES } from '~/server/services/marketing/launch-kit/directories'
import { bareHost } from '~/server/services/marketing/competitors/hosts'
import { citedSource } from './citations'
import { classifySource, SOURCE_TYPES_VERSION, type SourceContext, type SourceType } from './source-types'

/** Rows of one list in a response; the totals say how many there are. */
export const SOURCE_ROWS_MAX = 200

export interface SourceAnswer {
  promptId: string
  provider: string
  brandMentioned: boolean | null
  competitorsMentioned: { label: string }[]
  citations: { url: string; title?: string | null }[]
}

/** Where to act on a source: its launch kit item, or Mentions filtered by it. */
export type SourceAction = { kind: 'launch'; id: string; name: string } | { kind: 'mentions'; source: string }

const MENTION_SOURCES: Record<string, string> = {
  'reddit.com': 'reddit',
  'old.reddit.com': 'reddit',
  'news.ycombinator.com': 'hackernews',
  'bsky.app': 'bluesky',
}
const LAUNCH_BY_HOST = new Map(
  LAUNCH_DIRECTORIES.map((directory) => [bareHost(new URL(directory.url).hostname), directory])
)

export function sourceAction(domain: string): SourceAction | null {
  const source = MENTION_SOURCES[domain]
  if (source) return { kind: 'mentions', source }
  const directory = LAUNCH_BY_HOST.get(domain)
  return directory ? { kind: 'launch', id: directory.id, name: directory.name } : null
}

class Tally {
  answers = 0
  readonly providers = new Set<string>()
  readonly prompts = new Set<string>()

  add(answer: SourceAnswer) {
    this.answers++
    this.providers.add(answer.provider)
    this.prompts.add(answer.promptId)
  }
}

function increment(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1)
}

function ensure<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key)
  if (value === undefined) {
    value = make()
    map.set(key, value)
  }
  return value
}

/** Adds up answers one by one, so many runs can be read in batches without holding every citation. */
export class SourceCollector {
  private total = 0
  private readonly domains = new Map<string, Tally>()
  private readonly pages = new Map<string, Tally & { domain?: string; title?: string | null }>()
  private readonly gaps = new Map<string, Tally & { competitors?: Map<string, number> }>()
  /** Prompts whose answers cite a competitor's page and none of our own */
  private readonly rivalPrompts = new Map<string, { answers: number; pages: Map<string, number> }>()
  private gapAnswers = 0
  private readonly types = new Map<string, ReturnType<typeof classifySource>>()

  constructor(private readonly context: SourceContext) {}

  private type(domain: string) {
    return ensure(this.types, domain, () => classifySource(domain, this.context))
  }

  add(answer: SourceAnswer) {
    this.total++
    const domains = new Set<string>()
    const pages = new Map<string, { domain: string; title: string | null }>()
    for (const citation of answer.citations) {
      const source = citedSource(citation)
      if (!source) continue
      domains.add(source.domain)
      if (source.url && !pages.has(source.url)) {
        pages.set(source.url, { domain: source.domain, title: citation.title?.trim() || null })
      }
    }

    // A source counts once per answer, however often the answer cites it.
    for (const domain of domains) ensure(this.domains, domain, () => new Tally()).add(answer)
    for (const [url, page] of pages) {
      const tally = ensure(this.pages, url, () => Object.assign(new Tally(), { domain: page.domain }))
      tally.title ??= page.title
      tally.add(answer)
    }

    const rivals = new Set(answer.competitorsMentioned.map((competitor) => competitor.label))
    if (answer.brandMentioned === false && rivals.size > 0) {
      this.gapAnswers++
      for (const domain of domains) {
        // Nobody gets mentioned on their own site through a competitor's.
        if (['own', 'competitor'].includes(this.type(domain).type)) continue
        const tally = ensure(this.gaps, domain, () => new Tally()) as Tally & { competitors?: Map<string, number> }
        tally.add(answer)
        tally.competitors ??= new Map()
        for (const label of rivals) increment(tally.competitors, label)
      }
    }

    const rivalDomains = [...domains].filter((domain) => this.type(domain).type === 'competitor')
    if (rivalDomains.length > 0 && ![...domains].some((domain) => this.type(domain).type === 'own')) {
      const entry = ensure(this.rivalPrompts, answer.promptId, () => ({ answers: 0, pages: new Map() }))
      entry.answers++
      const rivalPages = [...pages].filter(([, page]) => this.type(page.domain).type === 'competitor')
      for (const [url] of rivalPages) increment(entry.pages, url)
      // The engine named the site but not the page
      for (const domain of rivalDomains) {
        if (!rivalPages.some(([, page]) => page.domain === domain)) increment(entry.pages, `https://${domain}`)
      }
    }
  }

  private row(tally: Tally, domain: string) {
    const { type, competitor } = this.type(domain)
    return {
      domain,
      type,
      competitor,
      answers: tally.answers,
      share: this.total === 0 ? 0 : tally.answers / this.total,
      providers: [...tally.providers].sort(),
      promptIds: [...tally.prompts],
    }
  }

  /** `limit` rows per list. */
  result(limit = SOURCE_ROWS_MAX) {
    const domains = [...this.domains]
      .map(([domain, tally]) => this.row(tally, domain))
      .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain))
    const pages = [...this.pages]
      .map(([url, tally]) => ({ url, title: tally.title ?? null, ...this.row(tally, tally.domain!) }))
      .sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url))
    const gaps = [...this.gaps]
      .map(([domain, tally]) => ({
        ...this.row(tally, domain),
        // Often, and for many questions: one prompt asked ten times is worth less than five prompts asked twice.
        score: tally.answers * tally.prompts.size,
        competitors: [...(tally.competitors ?? [])]
          .map(([label, answers]) => ({ label, answers }))
          .sort((a, b) => b.answers - a.answers || a.label.localeCompare(b.label)),
        action: sourceAction(domain),
      }))
      .sort((a, b) => b.score - a.score || b.answers - a.answers || a.domain.localeCompare(b.domain))
    const own = pages.filter((page) => page.type === 'own')
    const ownDomains = domains.filter((row) => row.type === 'own')

    return {
      classification: SOURCE_TYPES_VERSION,
      answers: this.total,
      /** Answers that name a competitor and not the brand */
      gapAnswers: this.gapAnswers,
      totals: { domains: domains.length, pages: pages.length, gaps: gaps.length, ownPages: own.length },
      domains: domains.slice(0, limit),
      pages: pages.slice(0, limit),
      gaps: gaps.slice(0, limit),
      own: {
        /** Our domains, also when an engine named the site but not the page */
        domains: ownDomains,
        pages: own.slice(0, limit),
        competitorPrompts: [...this.rivalPrompts]
          .map(([promptId, entry]) => ({
            promptId,
            answers: entry.answers,
            pages: [...entry.pages]
              .map(([url, answers]) => ({
                url,
                competitor: this.type(bareHost(new URL(url).hostname)).competitor,
                answers,
              }))
              .sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url))
              .slice(0, 10),
          }))
          .sort((a, b) => b.answers - a.answers || a.promptId.localeCompare(b.promptId)),
      },
    }
  }
}

export type { SourceType }
