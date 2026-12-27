/** Tags and languages of AI visibility prompts (#59), shared by the server and the UI. */

import { defaultLabelColor } from '~/lib/task-labels'

export const TAG_MAX_LENGTH = 40
export const MAX_TAGS_PER_PROMPT = 10

/** A tag as stored: trimmed, inner whitespace collapsed. */
export function normalizeTag(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Tags are the same when they differ only by case or spacing. */
export function tagKey(value: string): string {
  return normalizeTag(value).toLowerCase()
}

/**
 * Normalized tags without blanks and repeats. A tag that exists in `vocabulary` in another case takes that spelling,
 * so "seo" and "SEO" never live side by side.
 */
export function cleanTags(tags: readonly string[], vocabulary: readonly string[] = []): string[] {
  const spelling = new Map<string, string>()
  for (const tag of vocabulary) if (!spelling.has(tagKey(tag))) spelling.set(tagKey(tag), normalizeTag(tag))
  const out = new Map<string, string>()
  for (const tag of tags) {
    const key = tagKey(tag)
    if (key && !out.has(key)) out.set(key, spelling.get(key) ?? normalizeTag(tag))
  }
  return [...out.values()]
}

export function hasTag(tags: readonly string[], tag: string): boolean {
  const key = tagKey(tag)
  return tags.some((item) => tagKey(item) === key)
}

/** Every tag in use with its number of prompts, by name. */
export function countTags(prompts: readonly { tags: readonly string[] }[]): { name: string; prompts: number }[] {
  const counts = new Map<string, { name: string; prompts: number }>()
  for (const prompt of prompts) {
    for (const tag of prompt.tags) {
      const entry = counts.get(tagKey(tag))
      if (entry) entry.prompts++
      else counts.set(tagKey(tag), { name: tag, prompts: 1 })
    }
  }
  return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

/** A stable colour from the name; tags have no colour of their own. */
export function tagColor(name: string): string {
  return defaultLabelColor(name)
}

/** `en` or `pt-BR`. */
export function isPromptLocale(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(value)
}

/** Languages the prompt editor offers; the API takes any code. */
export const PROMPT_LOCALES = [
  'en',
  'da',
  'de',
  'es',
  'fi',
  'fr',
  'it',
  'ja',
  'ko',
  'nl',
  'no',
  'pl',
  'pt',
  'pt-BR',
  'sv',
  'zh',
] as const

export function localeLabel(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}
