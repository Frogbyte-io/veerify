import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingSite,
  marketingTerm,
} from '../../server/database/schema/marketing'

vi.stubGlobal('createError', createError)

const { loadVisibilityResults, loadVisibilitySources } =
  await import('../../server/services/marketing/visibility/results')
const { bulkUpdatePrompts, importPrompts, replaceSiteTag } =
  await import('../../server/services/marketing/visibility/prompt-tags')

const id = (name: string) => `vf_${name}_${randomUUID()}`
const org = id('org')
const projects = [id('p1'), id('p2'), id('p3')]
const sites = [id('s1'), id('s2'), id('s3')]
const [site, otherSite, writeSite] = sites as [string, string, string]
const prompts = { a: id('a'), b: id('b'), c: id('c'), other: id('other') }
const runs = { old: id('old'), mid: id('mid'), latest: id('latest'), active: id('active'), other: id('orun') }
const day = (value: string) => new Date(`${value}T12:00:00.000Z`)

function answer(runId: string, promptId: string, provider: string, mentioned: boolean | null, domain = 'x.com') {
  return {
    id: randomUUID(),
    runId,
    promptId,
    provider,
    model: 'm',
    sample: 1,
    status: 'done' as const,
    brandMentioned: mentioned,
    citationDomains: [domain],
    citations: [{ url: `https://www.${domain}/page?utm_source=x`, title: null }],
    competitorsMentioned: mentioned === false ? [{ label: 'Rival' }] : [],
  }
}

beforeAll(async () => {
  await db.insert(organization).values({ id: org, name: 'Org', slug: org.toLowerCase(), createdAt: new Date() })
  await db
    .insert(project)
    .values(projects.map((projectId, i) => ({ id: projectId, organizationId: org, slug: `p${i}`, name: `P${i}` })))
  await db.insert(marketingSite).values(
    sites.map((siteId, i) => ({
      id: siteId,
      projectId: projects[i]!,
      origin: `https://${i}.example.com`,
      verificationToken: randomUUID(),
    }))
  )
  await db.insert(marketingTerm).values({ id: id('t'), siteId: site, kind: 'brand', label: 'Acme', aliases: [] })
  const prompt = (promptId: string, siteId: string, tags: string[], locale: string, at: string) => ({
    id: promptId,
    siteId,
    text: `Question ${promptId}?`,
    tags,
    locale,
    createdAt: day(at),
  })
  await db
    .insert(aiVisibilityPrompt)
    .values([
      prompt(prompts.a, site, ['SEO'], 'en', '2026-01-01'),
      prompt(prompts.b, site, ['seo', 'pricing'], 'no', '2026-01-02'),
      prompt(prompts.c, site, [], 'en', '2026-01-03'),
      prompt(prompts.other, otherSite, ['SEO'], 'en', '2026-01-01'),
    ])
  const run = (runId: string, siteId: string, at: string, status: 'done' | 'partial' | 'running') => ({
    id: runId,
    siteId,
    trigger: 'manual' as const,
    status,
    providers: runId === runs.latest ? ['openai'] : ['openai', 'gemini'],
    createdAt: day(at),
  })
  await db
    .insert(aiVisibilityRun)
    .values([
      run(runs.old, site, '2026-10-01', 'done'),
      run(runs.mid, site, '2026-11-01', 'partial'),
      run(runs.latest, site, '2026-12-01', 'done'),
      run(runs.active, site, '2026-12-02', 'running'),
      run(runs.other, otherSite, '2026-11-01', 'done'),
    ])
  await db
    .insert(aiVisibilityAnswer)
    .values([
      answer(runs.old, prompts.a, 'openai', false, 'old.com'),
      answer(runs.mid, prompts.a, 'openai', true, 'mid.com'),
      answer(runs.mid, prompts.a, 'gemini', false),
      answer(runs.mid, prompts.b, 'openai', true),
      answer(runs.mid, prompts.c, 'openai', false),
      answer(runs.latest, prompts.a, 'openai', true, 'latest.com'),
      answer(runs.latest, prompts.c, 'openai', false),
      answer(runs.active, prompts.a, 'openai', true),
      answer(runs.other, prompts.other, 'openai', true, 'other.com'),
    ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
})

describe('loadVisibilityResults', () => {
  it('shows the latest finished run without a time range, with the trend of all runs', async () => {
    const data = await loadVisibilityResults(site, {})
    expect(data.run?.id).toBe(runs.latest)
    expect(data.runCount).toBe(1)
    expect(data.summary?.overall).toEqual({ mentioned: 1, total: 2, rate: 0.5 })
    expect(data.trend.map((point) => point.runId)).toEqual([runs.old, runs.mid, runs.latest])
    expect(data.options).toEqual({ tags: ['pricing', 'SEO'], locales: ['en', 'no'], providers: ['gemini', 'openai'] })
  })

  it('adds up the finished runs of a time range', async () => {
    const data = await loadVisibilityResults(site, { from: day('2026-10-15'), to: day('2026-12-31') })
    expect(data.runCount).toBe(2)
    expect(data.summary?.overall).toMatchObject({ mentioned: 3, total: 6 })
    expect(data.providers.sort()).toEqual(['gemini', 'openai'])
    expect(data.trend.map((point) => point.runId)).toEqual([runs.mid, runs.latest])
    expect(data.summary?.prompts.map((row) => [row.promptId, row.latestRunId])).toEqual([
      [prompts.a, runs.latest],
      [prompts.b, runs.mid],
      [prompts.c, runs.latest],
    ])
  })

  it('combines tag, engine, language and time, in results, sources and trend', async () => {
    const range = { from: day('2026-09-01') }
    const tagged = await loadVisibilityResults(site, { ...range, tag: 'seo' })
    expect(tagged.summary?.overall).toMatchObject({ mentioned: 3, total: 5 })

    const engine = await loadVisibilityResults(site, { ...range, tag: 'seo', provider: 'openai', locale: 'en' })
    expect(engine.providers).toEqual(['openai'])
    expect(engine.summary?.overall).toMatchObject({ mentioned: 2, total: 3 })
    expect(engine.summary?.topCitedDomains.map((entry) => entry.domain)).toEqual(['latest.com', 'mid.com', 'old.com'])
    expect(engine.trend.map((point) => point.rate)).toEqual([0, 1, 1])
  })

  it('gives an empty result when nothing matches, and no run outside the range', async () => {
    const none = await loadVisibilityResults(site, { tag: 'gone' })
    expect(none.run?.id).toBe(runs.latest)
    expect(none.summary?.overall.total).toBe(0)
    expect(none.trend).toEqual([])

    const outside = await loadVisibilityResults(site, { to: day('2026-01-01') })
    expect(outside).toMatchObject({ run: null, summary: null, trend: [] })
    expect(outside.options.tags).toContain('SEO')
  })
})

describe('loadVisibilitySources', () => {
  const origin = 'https://www.latest.com'

  it('reads the same answers as the results, with the same filters', async () => {
    const latest = await loadVisibilitySources({ id: site, origin }, {})
    expect(latest).toMatchObject({ runCount: 1, answers: 2, competitorCount: 0 })
    expect(latest.own.pages.map((page) => page.url)).toEqual(['https://latest.com/page'])
    expect(latest.prompts.map((prompt) => prompt.id)).toEqual([prompts.a, prompts.c])

    const range = await loadVisibilitySources({ id: site, origin }, { from: day('2026-09-01') })
    expect(range).toMatchObject({ runCount: 3, answers: 7, gapAnswers: 4 })
    expect(range.gaps.map((row) => [row.domain, row.answers])).toEqual([
      ['x.com', 3],
      ['old.com', 1],
    ])
    expect(range.domains.some((row) => row.domain === 'other.com')).toBe(false)

    const filtered = await loadVisibilitySources(
      { id: site, origin },
      { from: day('2026-09-01'), tag: 'seo', provider: 'openai', locale: 'en' }
    )
    expect(filtered.domains.map((row) => row.domain)).toEqual(['latest.com', 'mid.com', 'old.com'])
  })

  it('is empty when no run finished in that time', async () => {
    const none = await loadVisibilitySources({ id: site, origin }, { to: day('2026-01-01') })
    expect(none).toMatchObject({ runCount: 0, answers: 0, gaps: [], prompts: [] })
  })
})

describe('writes to several prompts', () => {
  const list = () => db.select().from(aiVisibilityPrompt).where(eq(aiVisibilityPrompt.siteId, writeSite))

  it('imports in order, tags, pauses and deletes, only on its own site', async () => {
    const imported = await importPrompts(
      writeSite,
      'prompt,tags\nWhat is the first tool?,A;b\nWhat is the second tool?,a'
    )
    expect(imported.added).toBe(2)
    expect(imported.prompts.map((p) => [p.text, p.tags])).toEqual([
      ['What is the first tool?', ['A', 'b']],
      ['What is the second tool?', ['A']],
    ])
    const [first, second] = imported.prompts.map((p) => p.id) as [string, string]

    const tagged = await bulkUpdatePrompts(writeSite, {
      promptIds: [first, second, prompts.a],
      action: 'tag',
      tags: ['B', 'new'],
    })
    expect(tagged).toMatchObject({ ok: true, missing: [prompts.a] })
    expect(tagged.ok && tagged.prompts.map((p) => p.tags)).toEqual([
      ['A', 'b', 'new'],
      ['A', 'b', 'new'],
    ])

    await bulkUpdatePrompts(writeSite, { promptIds: [first], action: 'untag', tags: ['NEW'] })
    await bulkUpdatePrompts(writeSite, { promptIds: [second], action: 'pause', tags: [] })
    expect((await list()).find((p) => p.id === first)?.tags).toEqual(['A', 'b'])
    expect((await list()).find((p) => p.id === second)?.active).toBe(false)

    // Renaming into an existing tag merges, in the spelling already used.
    expect(await replaceSiteTag(writeSite, 'a', 'B')).toBe(2)
    expect((await list()).map((p) => p.tags).sort()).toEqual([['b'], ['b', 'new']])
    expect(await replaceSiteTag(writeSite, 'missing', 'x')).toBe(0)
    expect(await replaceSiteTag(writeSite, 'b', null)).toBe(2)

    await bulkUpdatePrompts(writeSite, { promptIds: [first, prompts.a], action: 'delete', tags: [] })
    expect((await list()).map((p) => p.id)).toEqual([second])
    const [untouched] = await db.select().from(aiVisibilityPrompt).where(eq(aiVisibilityPrompt.id, prompts.a))
    expect(untouched?.tags).toEqual(['SEO'])
  })

  it('refuses to go over a cap and then changes nothing', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Which tool is number ${i}?`).join('\n')
    const imported = await importPrompts(writeSite, lines)
    expect(imported.paused).toBe(5)
    const promptIds = imported.prompts.map((p) => p.id)
    expect(await bulkUpdatePrompts(writeSite, { promptIds, action: 'activate', tags: [] })).toEqual({
      ok: false,
      reason: 'active_cap',
    })
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}`)
    await bulkUpdatePrompts(writeSite, { promptIds: [promptIds.at(-1)!], action: 'tag', tags: ten })
    expect(await bulkUpdatePrompts(writeSite, { promptIds, action: 'tag', tags: ['more'] })).toEqual({
      ok: false,
      reason: 'tag_cap',
    })
    expect((await list()).some((p) => p.tags.includes('more'))).toBe(false)
  })
})
