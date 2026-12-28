/** AI visibility analysis: deterministic term matching and structured extraction. */

import { z } from 'zod'
import type { LlmCitation } from '~/server/services/llm/types'
import type { MarketingTermInput, TermMention, AnswerExtraction, AnswerAnalysis } from './types'
import { citedSource } from './citations'

/**
 * Find mentions of marketing terms (brand, competitors, keywords) in text.
 * Case-insensitive, whole-word/phrase matching using unicode-aware word boundaries.
 *
 * Matches: "Veerify's", "**Veerify**", "Veerify." but NOT "Veerifying" or "unveerify"
 */
export function findTermMentions(text: string, terms: MarketingTermInput[]): TermMention[] {
  const results: TermMention[] = []

  for (const term of terms) {
    const searchTerms = [term.label, ...term.aliases.filter((a) => a.length > 0)]
    const matches: { index: number; termId: string; kind: typeof term.kind }[] = []

    for (const searchTerm of searchTerms) {
      // Build regex with unicode word boundaries
      // [\p{L}\p{N}] matches any letter or digit
      // Apostrophes are not word characters, so they don't break boundaries
      const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gui')

      let match
      while ((match = pattern.exec(text)) !== null) {
        matches.push({ index: match.index, termId: term.id, kind: term.kind })
      }
    }

    if (matches.length > 0) {
      matches.sort((a, b) => a.index - b.index)
      const firstIndex = matches[0].index
      const count = matches.length

      results.push({
        termId: term.id,
        kind: term.kind,
        firstIndex,
        count,
      })
    }
  }

  results.sort((a, b) => a.firstIndex - b.firstIndex)
  return results
}

/**
 * Extract unique domains from citations, lowercase, with www prefix removed.
 * Preserves order, skips invalid URLs.
 */
export function citationDomains(citations: LlmCitation[]): string[] {
  const domains = new Set<string>()
  for (const citation of citations) {
    const source = citedSource(citation)
    if (source) domains.add(source.domain)
  }
  return [...domains]
}

/**
 * JSON Schema for AnswerExtraction, conforming to OpenAI strict structured output format.
 */
export const EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    recommended: {
      type: 'array',
      items: {
        type: 'string',
      },
      description: 'Products or tools the answer recommends, in order presented',
    },
    brandSentiment: {
      type: ['string', 'null'],
      enum: ['positive', 'neutral', 'negative', null],
      description: 'Sentiment towards the brand when mentioned, or null if not mentioned',
    },
    sentimentScore: {
      type: ['integer', 'null'],
      description: 'How favourably the answer speaks of the brand, 0 to 100, or null if not mentioned',
    },
    framingQuote: {
      type: ['string', 'null'],
      description: 'The one sentence of the answer that says the most about the brand, copied word for word',
    },
    competitorSentiment: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The competitor, spelled as in the list' },
          score: { type: 'integer', description: 'How favourably the answer speaks of it, 0 to 100' },
        },
        required: ['name', 'score'],
        additionalProperties: false,
      },
      description: 'One entry per listed competitor the answer mentions',
    },
  },
  required: ['recommended', 'brandSentiment', 'sentimentScore', 'framingQuote', 'competitorSentiment'],
  additionalProperties: false,
}

/** Competitors scored per answer, so the reply stays well inside the smallest output limit. */
export const MAX_SCORED_COMPETITORS = 20
const MAX_QUOTE_LENGTH = 300

const scoreSchema = z.number().min(0).max(100).transform(Math.round)

const extractionSchema = z.object({
  recommended: z.array(z.string().trim().min(1).max(100)).max(30),
  brandSentiment: z.enum(['positive', 'neutral', 'negative']).nullable(),
  // A bad score or quote is dropped on its own: the ranking is still worth having
  sentimentScore: scoreSchema.nullable().optional().catch(null),
  framingQuote: z.string().nullable().optional().catch(null),
  competitorSentiment: z
    .array(
      z
        .object({ name: z.string().trim().min(1), score: scoreSchema })
        .nullable()
        .catch(null)
    )
    .transform((entries) => entries.filter((entry) => entry !== null))
    .optional()
    .catch([]),
})

/** Validates untrusted model output; anything malformed is treated as no extraction. */
export function parseExtraction(raw: unknown): AnswerExtraction | null {
  const parsed = extractionSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const MIN_RECOMMENDED_LENGTH = 2
const MIN_ALIAS_LENGTH = 3

/**
 * Whether a recommended name from the extraction refers to a term. Exact match
 * on the label or an alias (aliases of 3+ chars); substring containment only
 * when the shorter side is at least 3 chars, so tiny names never match by accident.
 */
function recommendedMatchesTerm(recommended: string, term: MarketingTermInput): boolean {
  const rec = recommended.toLowerCase().trim()
  if (rec.length < MIN_RECOMMENDED_LENGTH) return false
  const candidates = [term.label, ...term.aliases.filter((a) => a.trim().length >= MIN_ALIAS_LENGTH)]
  return candidates.some((c) => {
    const name = c.toLowerCase().trim()
    if (!name) return false
    if (rec === name) return true
    const shorter = Math.min(rec.length, name.length)
    return shorter >= MIN_ALIAS_LENGTH && (name.includes(rec) || rec.includes(name))
  })
}

/** Markdown marks, list bullets and spacing do not count when a quote is compared with its answer. */
function plainText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '')
    .replace(/^\s*(?:[-+•>#|]+|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function shorten(text: string): string {
  return text.length > MAX_QUOTE_LENGTH ? `${text.slice(0, MAX_QUOTE_LENGTH - 1).trimEnd()}…` : text
}

/**
 * The sentence shown as how the answer framed the brand. The model's pick counts only when it is really in the answer
 * and names the brand; otherwise it is the first sentence that does.
 */
export function framingQuote(
  text: string,
  brandTerms: MarketingTermInput[],
  picked: string | null | undefined
): string | null {
  const namesBrand = (sentence: string) => findTermMentions(sentence, brandTerms).length > 0
  const quote = plainText(picked ?? '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
  if (quote && plainText(text).toLowerCase().includes(quote.toLowerCase()) && namesBrand(quote)) return shorten(quote)
  const sentence = text
    .split(/\n+/)
    .flatMap((line) => plainText(line).split(/(?<=[.!?])\s+/))
    .find(namesBrand)
  return sentence ? shorten(sentence) : null
}

/**
 * Build system prompt instructions for the LLM extraction step.
 * Instructs the model to list recommended products and score how the brand and its competitors are described.
 */
export function buildExtractionSystemPrompt(brandLabel: string, competitors: string[] = []): string {
  const scored = competitors.slice(0, MAX_SCORED_COMPETITORS)
  return `You are analyzing an LLM answer to extract structured data.

List the products or tools the answer recommends in the order they are presented. Use normalized product names only (e.g., "Slack", "Notion", "GitHub").

Assess the sentiment of the answer towards the brand "${brandLabel}":
- "positive" if the answer speaks favorably of ${brandLabel}
- "neutral" if ${brandLabel} is mentioned factually or without sentiment
- "negative" if the answer criticizes or discourages ${brandLabel}
- null if ${brandLabel} is not mentioned at all

Give the same as "sentimentScore" from 0 to 100: 0 to 39 is negative, 40 to 60 neutral, 61 to 100 positive, and 50 is a plain mention without judgement. Use null if ${brandLabel} is not mentioned.

As "framingQuote", copy the one sentence of the answer that says the most about ${brandLabel}, word for word and at most ${MAX_QUOTE_LENGTH} characters. Use null if ${brandLabel} is not mentioned.

${
  scored.length
    ? `As "competitorSentiment", score each of these competitors the answer mentions in the same way, and leave out the others: ${scored.map((name) => `"${name}"`).join(', ')}.`
    : 'Return an empty array as "competitorSentiment".'
}

Return a JSON object with "recommended" (array of strings), "brandSentiment" (string or null), "sentimentScore" (integer or null), "framingQuote" (string or null) and "competitorSentiment" (array of { "name", "score" }).`
}

/**
 * Build a complete analysis from answer text, citations, terms, and LLM extraction.
 *
 * If extraction is null, falls back to ranking based on first mention order in text.
 */
export function buildAnalysis(
  text: string,
  citations: LlmCitation[],
  terms: MarketingTermInput[],
  rawExtraction: AnswerExtraction | null | unknown
): AnswerAnalysis {
  const extraction = rawExtraction == null ? null : parseExtraction(rawExtraction)
  // Find all term mentions in the text
  const mentions = findTermMentions(text, terms)

  // Build maps for quick lookup
  const brandTerms = terms.filter((t) => t.kind === 'brand')
  const competitorTerms = terms.filter((t) => t.kind === 'competitor')

  const mentionMap = new Map(mentions.map((m) => [m.termId, m]))

  // Check if brand is mentioned
  const brandMentioned = brandTerms.some((t) => mentionMap.has(t.id))

  // Determine brand rank
  let brandRank: number | null = null
  if (extraction?.recommended && brandMentioned) {
    // Try to find brand in recommended list
    for (let i = 0; i < extraction.recommended.length; i++) {
      if (brandTerms.some((t) => recommendedMatchesTerm(extraction.recommended[i], t))) {
        brandRank = i + 1
        break
      }
    }
  }

  // Fallback: use first mention order among all terms
  if (brandRank === null && brandMentioned) {
    const allMentioned = Array.from(mentionMap.entries()).sort((a, b) => a[1].firstIndex - b[1].firstIndex)
    const brandPosition = allMentioned.findIndex(([termId]) => brandTerms.some((t) => t.id === termId))
    if (brandPosition >= 0) {
      brandRank = brandPosition + 1
    }
  }

  // Determine competitor ranks
  const competitorsMentioned: AnswerAnalysis['competitorsMentioned'] = []

  for (const compTerm of competitorTerms) {
    if (!mentionMap.has(compTerm.id)) continue

    let compRank: number | null = null

    if (extraction?.recommended) {
      // Try to find competitor in recommended list
      for (let i = 0; i < extraction.recommended.length; i++) {
        if (recommendedMatchesTerm(extraction.recommended[i], compTerm)) {
          compRank = i + 1
          break
        }
      }
    }

    if (compRank === null && mentionMap.has(compTerm.id)) {
      // Fallback: based on mention order relative to all mentioned terms
      const allMentioned = Array.from(mentionMap.entries()).sort((a, b) => a[1].firstIndex - b[1].firstIndex)
      const position = allMentioned.findIndex(([termId]) => termId === compTerm.id)
      if (position >= 0) {
        compRank = position + 1
      }
    }

    competitorsMentioned.push({
      termId: compTerm.id,
      label: compTerm.label,
      rank: compRank,
      sentimentScore:
        extraction?.competitorSentiment?.find((entry) => sameName(entry.name, compTerm.label))?.score ?? null,
    })
  }

  return {
    brandMentioned,
    brandRank,
    competitorsMentioned,
    citationDomains: citationDomains(citations),
    brandSentiment: extraction?.brandSentiment ?? null,
    sentimentScore: brandMentioned ? (extraction?.sentimentScore ?? null) : null,
    framingQuote: brandMentioned ? framingQuote(text, brandTerms, extraction?.framingQuote) : null,
  }
}
