/** The `tag`, `provider`, `locale`, `from` and `to` filters of the AI visibility results (#59). */

import { z } from 'zod'
import { dayParam } from '~/lib/visibility-filters'
import { hasTag, isPromptLocale, TAG_MAX_LENGTH, normalizeTag } from '~/lib/visibility-prompts'

/** `YYYY-MM-DD` (a UTC day) or an ISO date-time. */
function boundary(end: boolean) {
  return z.string().transform((value, ctx) => {
    const day = dayParam(value)
    if (day) return new Date(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}Z`)
    const date = new Date(value)
    if (/^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(date.getTime())) return date
    ctx.addIssue({ code: 'custom', message: 'Use a date like 2026-12-24 or an ISO date-time' })
    return z.NEVER
  })
}

/** An empty parameter is no filter. */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const visibilityFilterSchema = z
  .object({
    tag: optional(z.string().transform(normalizeTag).pipe(z.string().max(TAG_MAX_LENGTH))),
    provider: optional(z.enum(['anthropic', 'openai', 'gemini', 'perplexity'])),
    locale: optional(z.string().refine(isPromptLocale, 'Use a language code like "en" or "pt-BR"')),
    from: optional(boundary(false)),
    to: optional(boundary(true)),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: '`from` must not be after `to`',
    path: ['from'],
  })

export interface VisibilityFilterInput {
  tag?: string
  provider?: string
  locale?: string
  from?: Date
  to?: Date
}

/** Prompts that match both the tag (ignoring case) and the language. */
export function filterPrompts<T extends { tags: string[]; locale: string }>(
  prompts: T[],
  filters: Pick<VisibilityFilterInput, 'tag' | 'locale'>
): T[] {
  return prompts.filter(
    (prompt) =>
      (!filters.tag || hasTag(prompt.tags, filters.tag)) && (!filters.locale || prompt.locale === filters.locale)
  )
}
