import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  aiVisibilityPrompt,
  gscConnection,
  gscQueryStat,
  marketingSite,
  marketingTerm,
} from '../../server/database/schema/marketing'

vi.stubGlobal('createError', createError)
const llm = vi.hoisted(() => ({ callOrgLlm: vi.fn() }))
vi.mock('~/server/services/marketing/llm-call', () => llm)

const { loadSearchStats, loadSearchSuggestions, rewordSearchSuggestions } =
  await import('../../server/services/marketing/visibility/search-suggestions')
const { removeGscConnection } = await import('../../server/services/marketing/search/connection')

/** AI visibility prompts from Search Console queries (#63). */
const id = (name: string) => `vss_${name}_${randomUUID()}`
const org = id('org')
const site = { id: id('s1'), origin: 'https://www.acme.example' }
const other = { id: id('s2'), origin: 'https://other.example' }

beforeAll(async () => {
  await db.insert(organization).values({ id: org, name: 'Org', slug: org.toLowerCase(), createdAt: new Date() })
  for (const [i, item] of [site, other].entries()) {
    const projectId = id('p')
    await db.insert(project).values({ id: projectId, organizationId: org, slug: `p${i}`, name: `P${i}` })
    await db.insert(marketingSite).values({ ...item, projectId, verificationToken: randomUUID() })
  }
  await db.insert(marketingTerm).values([
    { id: id('b'), siteId: site.id, kind: 'brand', label: 'Acme Desk', aliases: ['adesk'] },
    { id: id('c'), siteId: site.id, kind: 'competitor', label: 'UserVoice', aliases: [] },
  ])
  await db.insert(aiVisibilityPrompt).values([
    { id: id('q'), siteId: site.id, text: 'Tracked?', source: 'gsc', sourceQuery: 'what is a feedback board' },
    { id: id('q'), siteId: other.id, text: 'Other?', source: 'gsc', sourceQuery: 'best feedback tool' },
  ])
  const stat = (siteId: string, periodEnd: string, query: string, impressions: number) => ({
    siteId,
    periodEnd,
    query,
    impressions,
    clicks: 2,
    ctr: 0.1,
    position: 4,
  })
  await db
    .insert(gscQueryStat)
    .values([
      stat(site.id, '2026-12-20', 'best old query tool', 9000),
      stat(site.id, '2026-12-21', 'uservoice alternatives', 300),
      stat(site.id, '2026-12-21', 'best feedback tool', 700),
      stat(site.id, '2026-12-21', 'what is a feedback board', 500),
      stat(site.id, '2026-12-21', 'adesk vs uservoice', 800),
      stat(site.id, '2026-12-21', 'acme vs uservoice', 800),
      stat(site.id, '2026-12-21', 'how to collect feedback', 9),
      stat(other.id, '2026-12-21', 'how to do something else', 900),
    ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
})

describe('search suggestions', () => {
  it('ask to connect when there is no connection, and never fail', async () => {
    const data = await loadSearchSuggestions(site)
    expect(['not_connected', 'unavailable']).toContain(data.status)
    expect(data.suggestions).toEqual([])
    expect((await rewordSearchSuggestions(site, org)).suggestions).toEqual([])
    expect(llm.callOrgLlm).not.toHaveBeenCalled()
  })

  it('use only the latest searches of this site', async () => {
    await db.insert(gscConnection).values([
      { siteId: site.id, encryptedRefreshToken: 'x', propertyUrl: 'sc-domain:acme.example', status: 'connected' },
      { siteId: other.id, encryptedRefreshToken: 'x', status: 'needs_property' },
    ])
    const data = await loadSearchSuggestions(site)
    expect(data).toMatchObject({ status: 'ready', periodEnd: '2026-12-21' })
    expect(data.suggestions.map((item) => [item.text, item.impressions])).toEqual([
      ['What is the best feedback tool?', 700],
      ['What are the best alternatives to UserVoice?', 300],
    ])
    expect(await loadSearchStats(site.id, ['what is a feedback board', 'gone'])).toEqual([
      { query: 'what is a feedback board', impressions: 500, clicks: 2, position: 4 },
    ])
  })

  it('send only the terms to the AI provider, and fall back to the own wording', async () => {
    llm.callOrgLlm.mockResolvedValueOnce({ data: { questions: [{ id: 0, text: 'Which feedback tool is best?' }] } })
    const data = await rewordSearchSuggestions(site, org)
    expect(data.suggestions.map((item) => item.text)).toEqual([
      'Which feedback tool is best?',
      'What are the best alternatives to UserVoice?',
    ])
    const [organizationId, request] = llm.callOrgLlm.mock.calls[0]!
    expect(organizationId).toBe(org)
    expect(JSON.parse(request.input)).toEqual([
      { id: 0, search: 'best feedback tool', draft: 'What is the best feedback tool?' },
      { id: 1, search: 'uservoice alternatives', draft: 'What are the best alternatives to UserVoice?' },
    ])
  })

  it('forget the query of a prompt when Search Console is disconnected', async () => {
    await removeGscConnection(site.id)
    const rows = await db.select().from(aiVisibilityPrompt).where(eq(aiVisibilityPrompt.siteId, site.id))
    expect(rows).toEqual([expect.objectContaining({ text: 'Tracked?', source: 'gsc', sourceQuery: null })])
    const [kept] = await db.select().from(aiVisibilityPrompt).where(eq(aiVisibilityPrompt.siteId, other.id))
    expect(kept!.sourceQuery).toBe('best feedback tool')
  })
})
