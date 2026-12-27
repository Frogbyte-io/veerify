/** CSV import of AI visibility prompts (#59): what a file's rows turn into, before anything is stored. */

import {
  cleanTags,
  hasTag,
  isPromptLocale,
  MAX_TAGS_PER_PROMPT,
  TAG_MAX_LENGTH,
  tagKey,
} from '~/lib/visibility-prompts'
import { normalizeCsvHeader, parseCsv } from '~/server/services/imports/converters/csv-parse'
import { MAX_ACTIVE_PROMPTS, MAX_TOTAL_PROMPTS, promptTextSchema } from './prompts'

export const IMPORT_MAX_ROWS = 500
export const IMPORT_MAX_CHARS = 500_000

const TEXT_HEADERS = ['prompt', 'text', 'question']
const TAG_HEADERS = ['tags', 'tag']
const LOCALE_HEADERS = ['locale', 'language', 'lang']
const ACTIVE_HEADERS = ['active']

export interface ImportRow {
  text: string
  tags: string[]
  locale: string
  active: boolean
}

export interface SkippedRow {
  row: number
  text: string
  reason: string
}

export interface ExistingPrompt {
  text: string
  active: boolean
  tags: string[]
}

/** With a header row: columns by name, separated by commas or semicolons (Excel). Without one: a prompt per line. */
export function readPromptRows(
  csv: string
): { row: number; text: string; tags: string; locale: string; active: string }[] {
  for (const delimiter of [',', ';', '\t']) {
    const table = parseCsv(csv, delimiter)
    const headers = (table[0] ?? []).map(normalizeCsvHeader)
    const column = (names: string[]) => headers.findIndex((header) => names.includes(header))
    const text = column(TEXT_HEADERS)
    if (text < 0) continue
    const [tags, locale, active] = [column(TAG_HEADERS), column(LOCALE_HEADERS), column(ACTIVE_HEADERS)]
    const cell = (row: string[], index: number) => (index < 0 ? '' : (row[index] ?? '').trim())
    return table.slice(1).map((row, index) => ({
      row: index + 2,
      text: cell(row, text),
      tags: cell(row, tags),
      locale: cell(row, locale),
      active: cell(row, active),
    }))
  }
  return csv
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .map((line, index) => ({
      row: index + 1,
      text: line
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .replaceAll('""', '"')
        .trim(),
      tags: '',
      locale: '',
      active: '',
    }))
    .filter((row) => row.text)
}

export function planPromptImport(csv: string, existing: ExistingPrompt[]) {
  const add: ImportRow[] = []
  const skipped: SkippedRow[] = []
  const seen = new Set(existing.map((prompt) => prompt.text.trim().toLowerCase()))
  const vocabulary = existing.flatMap((prompt) => prompt.tags)
  let active = existing.filter((prompt) => prompt.active).length
  let paused = 0

  for (const row of readPromptRows(csv)) {
    const skip = (reason: string) => skipped.push({ row: row.row, text: row.text.slice(0, 80), reason })
    const text = promptTextSchema.safeParse(row.text)
    if (!text.success) {
      skip(text.error.issues[0]?.message ?? 'Not a valid prompt')
      continue
    }
    const key = text.data.toLowerCase()
    if (seen.has(key)) {
      skip('This prompt already exists')
      continue
    }
    const tags = cleanTags(row.tags.split(/[;,|]/), vocabulary)
    if (tags.length > MAX_TAGS_PER_PROMPT || tags.some((tag) => tag.length > TAG_MAX_LENGTH)) {
      skip(`At most ${MAX_TAGS_PER_PROMPT} tags of ${TAG_MAX_LENGTH} characters`)
      continue
    }
    const locale = row.locale || 'en'
    if (!isPromptLocale(locale)) {
      skip('Use a language code like "en" or "pt-BR"')
      continue
    }
    if (existing.length + add.length >= MAX_TOTAL_PROMPTS) {
      skip(`You can have at most ${MAX_TOTAL_PROMPTS} prompts`)
      continue
    }
    // Rows over the active cap are still imported, paused.
    const wanted = !/^(false|no|0|paused)$/i.test(row.active)
    const on = wanted && active < MAX_ACTIVE_PROMPTS
    if (wanted && !on) paused++
    if (on) active++
    seen.add(key)
    vocabulary.push(...tags.filter((tag) => !hasTag(vocabulary, tag)))
    add.push({ text: text.data, tags, locale, active: on })
  }
  return { add, skipped, paused }
}

/** `tags` with every tag that means `from` replaced by `to`, or removed when `to` is null. */
export function replaceTag(tags: string[], from: string, to: string | null): string[] {
  const key = tagKey(from)
  return cleanTags(tags.flatMap((tag) => (tagKey(tag) === key ? (to === null ? [] : [to]) : [tag])))
}
