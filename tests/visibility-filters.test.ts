import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VISIBILITY_FILTERS,
  hasVisibilityFilters,
  readVisibilityFilters,
  visibilityApiQuery,
  visibilityFiltersQuery,
} from '~/lib/visibility-filters'
import { cleanTags, countTags, isPromptLocale } from '~/lib/visibility-prompts'
import { filterPrompts, visibilityFilterSchema } from '~/server/services/marketing/visibility/filters'
import { planPromptImport, readPromptRows, replaceTag } from '~/server/services/marketing/visibility/prompt-import'
import { promptTagsSchema } from '~/server/services/marketing/visibility/prompts'

describe('filters in the address', () => {
  it('round-trips every filter and keeps other parameters', () => {
    const filters = {
      tag: 'Åpen & fri',
      provider: 'openai',
      locale: 'pt-BR',
      range: 'custom' as const,
      from: '2026-11-01',
      to: '2026-11-30',
    }
    const query = visibilityFiltersQuery({ other: 'x', tag: 'old' }, filters)
    expect(query.other).toBe('x')
    expect(readVisibilityFilters(query)).toEqual(filters)
  })

  it('leaves defaults out and ignores unknown values', () => {
    expect(visibilityFiltersQuery({ range: '30d', tag: 'a' }, DEFAULT_VISIBILITY_FILTERS)).toEqual({})
    expect(readVisibilityFilters({ engine: 'bing', lang: 'english', range: '7y', from: '2026-02-31' })).toEqual(
      DEFAULT_VISIBILITY_FILTERS
    )
    expect(hasVisibilityFilters(DEFAULT_VISIBILITY_FILTERS)).toBe(false)
    expect(hasVisibilityFilters({ ...DEFAULT_VISIBILITY_FILTERS, tag: 'a' })).toBe(true)
  })

  it('drops days that do not belong to a preset, and reads bare days as custom', () => {
    expect(readVisibilityFilters({ range: '30d', from: '2026-01-01' })).toMatchObject({ range: '30d', from: '' })
    expect(readVisibilityFilters({ from: '2026-01-01' })).toMatchObject({ range: 'custom', from: '2026-01-01' })
  })

  it('turns ranges into exact times, and the latest run into none', () => {
    const now = new Date('2026-12-27T12:00:00Z')
    expect(visibilityApiQuery(DEFAULT_VISIBILITY_FILTERS, now)).toEqual({})
    expect(visibilityApiQuery({ ...DEFAULT_VISIBILITY_FILTERS, range: '30d', provider: 'gemini' }, now)).toEqual({
      provider: 'gemini',
      from: '2026-11-27T12:00:00.000Z',
    })
    const custom = visibilityApiQuery(
      { ...DEFAULT_VISIBILITY_FILTERS, range: 'custom', from: '2026-12-01', to: '2026-12-01' },
      now
    )
    expect(new Date(custom.to).getTime() - new Date(custom.from).getTime()).toBe(24 * 60 * 60 * 1000 - 1)
  })
})

describe('filters of the API', () => {
  it('reads days as whole UTC days and refuses what is not a date, engine or language', () => {
    const parsed = visibilityFilterSchema.parse({ tag: ' a  b ', from: '2026-12-01', to: '2026-12-02', provider: '' })
    expect(parsed).toEqual({
      tag: 'a b',
      provider: undefined,
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-02T23:59:59.999Z'),
    })
    for (const query of [
      { from: 'yesterday' },
      { from: '2026-13-01' },
      { provider: 'bing' },
      { locale: 'English' },
      { from: '2026-12-02', to: '2026-12-01' },
    ]) {
      expect(visibilityFilterSchema.safeParse(query).success).toBe(false)
    }
  })

  it('combines tag and language', () => {
    const prompts = [
      { id: 1, tags: ['SEO'], locale: 'en' },
      { id: 2, tags: ['seo', 'x'], locale: 'no' },
      { id: 3, tags: ['x'], locale: 'no' },
    ]
    const ids = (filters: { tag?: string; locale?: string }) => filterPrompts(prompts, filters).map((p) => p.id)
    expect(ids({})).toEqual([1, 2, 3])
    expect(ids({ tag: 'Seo' })).toEqual([1, 2])
    expect(ids({ locale: 'no' })).toEqual([2, 3])
    expect(ids({ tag: 'seo', locale: 'no' })).toEqual([2])
    expect(ids({ tag: 'gone' })).toEqual([])
  })
})

describe('tags', () => {
  it('cleans, counts and replaces ignoring case', () => {
    expect(cleanTags([' a ', 'A', '', 'New  one'], ['NEW one'])).toEqual(['a', 'NEW one'])
    expect(countTags([{ tags: ['b', 'A'] }, { tags: ['a'] }])).toEqual([
      { name: 'A', prompts: 2 },
      { name: 'b', prompts: 1 },
    ])
    expect(replaceTag(['a', 'b'], 'A', 'B')).toEqual(['B'])
    expect(replaceTag(['a', 'b'], 'A', null)).toEqual(['b'])
    expect(promptTagsSchema.safeParse(Array.from({ length: 11 }, (_, i) => `t${i}`)).success).toBe(false)
    expect(promptTagsSchema.parse(Array.from({ length: 11 }, () => 'same'))).toEqual(['same'])
    expect(['en', 'nb', 'pt-BR'].every(isPromptLocale)).toBe(true)
    expect(isPromptLocale('EN')).toBe(false)
  })
})

describe('CSV import', () => {
  const question = (n: number) => `Which feedback tool is number ${n}?`

  it('reads comma and Excel semicolon files by column name', () => {
    const comma = 'Prompt,Tags,Locale,Active\n"Best tool, for teams?","seo;pricing",no,false\n'
    const semicolon = '\uFEFFtags;prompt\r\nseo,pricing;Best tool, for teams?\r\n'
    expect(readPromptRows(comma)).toEqual([
      { row: 2, text: 'Best tool, for teams?', tags: 'seo;pricing', locale: 'no', active: 'false' },
    ])
    expect(readPromptRows(semicolon)).toEqual([
      { row: 2, text: 'Best tool, for teams?', tags: 'seo,pricing', locale: '', active: '' },
    ])
  })

  it('takes each line as a prompt without a header, commas included', () => {
    expect(readPromptRows('Fast, cheap or good?\n\n"Which ""best"" tool?"\n').map((row) => row.text)).toEqual([
      'Fast, cheap or good?',
      'Which "best" tool?',
    ])
  })

  it('skips bad and known rows with a reason and keeps known tag spelling', () => {
    const csv = [
      'prompt,tags,locale',
      'short,,',
      `${question(1)},,`,
      `${question(2)},seo|Seo|new,`,
      `${question(2).toUpperCase()},,`,
      `${question(3)},,english`,
      `${question(4)},${'x'.repeat(41)},`,
    ].join('\n')
    const plan = planPromptImport(csv, [{ text: question(1), active: true, tags: ['SEO'] }])
    expect(plan.add).toEqual([{ text: question(2), tags: ['SEO', 'new'], locale: 'en', active: true }])
    expect(plan.skipped.map((row) => row.row)).toEqual([2, 3, 5, 6, 7])
    expect(plan.skipped[1]!.reason).toBe('This prompt already exists')
  })

  it('pauses rows over 25 active prompts and skips rows over 100', () => {
    const existing = Array.from({ length: 24 }, (_, i) => ({ text: question(i), active: true, tags: [] }))
    const lines = Array.from({ length: 80 }, (_, i) => question(100 + i)).join('\n')
    const plan = planPromptImport(lines, existing)
    expect(plan.add).toHaveLength(76)
    expect(plan.add.filter((row) => row.active)).toHaveLength(1)
    expect(plan.paused).toBe(75)
    expect(plan.skipped).toHaveLength(4)
  })
})
