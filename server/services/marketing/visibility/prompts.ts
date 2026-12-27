/** Prompt validation and LLM-suggested prompts for AI visibility. */

import { z } from 'zod'
import type { LlmProviderId } from '~/server/services/llm/types'
import { cleanTags, isPromptLocale, MAX_TAGS_PER_PROMPT, normalizeTag, TAG_MAX_LENGTH } from '~/lib/visibility-prompts'

export const PROMPT_MIN_LENGTH = 10
export const PROMPT_MAX_LENGTH = 300
export const MAX_ACTIVE_PROMPTS = 25
/** Active + inactive prompts per site */
export const MAX_TOTAL_PROMPTS = 100
export const SUGGESTION_COUNT = 8

export const promptTextSchema = z
  .string()
  .trim()
  .min(PROMPT_MIN_LENGTH, `Prompt must be at least ${PROMPT_MIN_LENGTH} characters`)
  .max(PROMPT_MAX_LENGTH, `Prompt must be ${PROMPT_MAX_LENGTH} characters or fewer`)

export const promptTagSchema = z
  .string()
  .transform(normalizeTag)
  .pipe(
    z
      .string()
      .min(1, 'A tag cannot be empty')
      .max(TAG_MAX_LENGTH, `A tag must be ${TAG_MAX_LENGTH} characters or fewer`)
  )

/** A prompt's whole set of tags: cleaned, unique ignoring case. */
export const promptTagsSchema = z
  .array(promptTagSchema)
  .max(100)
  .transform((tags) => cleanTags(tags))
  .pipe(z.array(z.string()).max(MAX_TAGS_PER_PROMPT, `A prompt can have at most ${MAX_TAGS_PER_PROMPT} tags`))

export const promptLocaleSchema = z.string().trim().refine(isPromptLocale, 'Use a language code like "en" or "pt-BR"')

/** Order in which a workspace's keys are tried for suggestions: Anthropic first, then OpenAI, Gemini, Perplexity. */
export function pickSuggestionProvider(credentials: { provider: string; status: string }[]): LlmProviderId | null {
  for (const id of ['anthropic', 'openai', 'gemini', 'perplexity'] as const) {
    if (credentials.some((c) => c.provider === id && c.status !== 'invalid')) return id
  }
  return null
}

export const SUGGESTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    prompts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'A question a potential customer might ask an AI assistant' },
          tags: { type: 'array', items: { type: 'string' }, description: '1 or 2 short tags, e.g. a topic' },
        },
        required: ['text', 'tags'],
        additionalProperties: false,
      },
    },
  },
  required: ['prompts'],
  additionalProperties: false,
}

export interface SuggestionInput {
  name: string
  description: string | null
  categoryNames: string[]
}

export function buildSuggestionSystemPrompt(): string {
  return `You help a software team measure whether AI assistants recommend their product.
Given a product name, description and the names of its feedback categories, write ${SUGGESTION_COUNT} questions that a potential customer might ask an AI assistant when looking for a tool that solves the problem this product solves.
Rules:
- Questions are generic and category-level (for example "What is the best tool for collecting user feedback for a small SaaS?").
- Never include the product's own name.
- Each question is between ${PROMPT_MIN_LENGTH} and ${PROMPT_MAX_LENGTH} characters.
- Vary the phrasing: recommendations, comparisons, "alternatives to" and how-to questions.
- Give each question 1 or 2 short lower-case tags: its topic (for example "feedback" or "pricing") and, when clear, the funnel stage ("awareness", "comparison" or "decision"). Reuse the same tag for related questions.
Return a JSON object with a "prompts" array of objects with "text" and "tags".`
}

/** The only product facts sent to the provider: name, description and category names. */
export function buildSuggestionInput(input: SuggestionInput): string {
  const lines = [`Product name: ${input.name}`]
  if (input.description?.trim()) lines.push(`Description: ${input.description.trim().slice(0, 1000)}`)
  if (input.categoryNames.length > 0) lines.push(`Feedback categories: ${input.categoryNames.join(', ')}`)
  return lines.join('\n')
}

export interface PromptSuggestion {
  text: string
  tags: string[]
}

const SUGGESTED_TAGS_PER_PROMPT = 3

/**
 * Cleans model output: valid length, de-duplicated (also against existing prompts), capped. Tags take the spelling of
 * a tag the site already has; that match happens here, so existing tags are never sent to the provider.
 */
export function normalizeSuggestions(
  raw: unknown,
  existing: string[],
  productName?: string,
  existingTags: string[] = []
): PromptSuggestion[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set(existing.map((t) => t.trim().toLowerCase()))
  const vocabulary = [...existingTags]
  const out: PromptSuggestion[] = []
  for (const item of raw) {
    const source = typeof item === 'string' ? { text: item } : (item as { text?: unknown; tags?: unknown } | null)
    if (typeof source?.text !== 'string') continue
    const text = source.text.trim()
    if (text.length < PROMPT_MIN_LENGTH || text.length > PROMPT_MAX_LENGTH) continue
    if (productName && text.toLowerCase().includes(productName.toLowerCase())) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const rawTags = Array.isArray(source.tags) ? source.tags.filter((t): t is string => typeof t === 'string') : []
    const tags = cleanTags(rawTags, vocabulary)
      .filter((tag) => tag.length <= TAG_MAX_LENGTH)
      .slice(0, SUGGESTED_TAGS_PER_PROMPT)
    vocabulary.push(...tags)
    out.push({ text, tags })
    if (out.length >= SUGGESTION_COUNT) break
  }
  return out
}
