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
  gscConnection,
  gscQueryStat,
  launchKitItem,
  marketingRecommendation,
  marketingSite,
  marketingTerm,
  mention,
  seoAudit,
  seoIssue,
} from '../../server/database/schema/marketing'

vi.stubGlobal('createError', createError)
const callOrgLlm = vi.hoisted(() => vi.fn())
vi.mock('~/server/services/marketing/llm-call', () => ({ callOrgLlm }))

const { decideRecommendation, groupRecommendations, serializeRecommendation, syncRecommendations } =
  await import('../../server/services/marketing/recommendations/store')
const { loadWeeklyRecommendations } = await import('../../server/services/marketing/recommendations/digest')
const { rewordRecommendations } = await import('../../server/services/marketing/recommendations/rewrite')

const id = (name: string) => `rec_${name}_${randomUUID()}`
const org = id('org')
const projectId = id('p')
const NOW = new Date('2026-12-10T12:00:00Z')
const YESTERDAY = new Date('2026-12-09T12:00:00Z')
const site = { id: id('s'), origin: 'https://acme.example.com', projectId }
const mentionId = id('m')
const statuses = async () =>
  Object.fromEntries((await syncRecommendations(site, NOW)).map((row) => [row.key, row.status]))
const rowOf = async (key: string) => (await syncRecommendations(site, NOW)).find((row) => row.key === key)!

beforeAll(async () => {
  await db.insert(organization).values({ id: org, name: 'Org', slug: org.toLowerCase(), createdAt: NOW })
  await db.insert(project).values({ id: projectId, organizationId: org, slug: 'p', name: 'P' })
  await db.insert(marketingSite).values({ ...site, verificationToken: randomUUID() })
  await db.insert(marketingTerm).values([
    { id: id('b'), siteId: site.id, kind: 'brand', label: 'Acme', aliases: [] },
    {
      id: id('c'),
      siteId: site.id,
      kind: 'competitor',
      label: 'Rival',
      aliases: [],
      competitorDomain: 'rival.example',
    },
  ])
  const promptId = id('prompt')
  const runId = id('run')
  await db.insert(aiVisibilityPrompt).values({ id: promptId, siteId: site.id, text: 'Best feedback tool?' })
  await db.insert(aiVisibilityRun).values({
    id: runId,
    siteId: site.id,
    trigger: 'manual',
    status: 'done',
    providers: ['openai'],
    createdAt: YESTERDAY,
    finishedAt: YESTERDAY,
  })
  await db.insert(aiVisibilityAnswer).values(
    Array.from({ length: 6 }, (_, sample) => ({
      id: randomUUID(),
      runId,
      promptId,
      provider: 'openai',
      model: 'm',
      sample,
      status: 'done' as const,
      brandMentioned: sample === 0,
      competitorsMentioned: [{ label: 'Rival' }],
      citations: [{ url: 'https://www.producthunt.com/products/rival' }, { url: 'https://rival.example/pricing' }],
    }))
  )
  const auditId = id('audit')
  await db.insert(seoAudit).values({
    id: auditId,
    siteId: site.id,
    trigger: 'manual',
    status: 'done',
    pageLimit: 10,
    pagesFetched: 3,
    createdAt: YESTERDAY,
    finishedAt: YESTERDAY,
  })
  await db.insert(seoIssue).values({
    id: randomUUID(),
    auditId,
    ruleId: 'robots-blocks-ai-crawler',
    severity: 'warning',
    details: { bot: 'PerplexityBot', purpose: 'ai-search' },
  })
  await db.insert(mention).values({
    id: mentionId,
    siteId: site.id,
    source: 'reddit',
    externalId: 'x',
    url: 'https://reddit.com/x',
    excerpt: 'Which tool?',
    kind: 'opportunity',
    publishedAt: YESTERDAY,
  })
  await db.insert(gscQueryStat).values({
    siteId: site.id,
    periodEnd: '2026-12-07',
    query: 'feedback',
    clicks: 1,
    impressions: 1000,
    ctr: 0.001,
    position: 2,
  })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
})

describe('recommendations of a site', () => {
  it('reads every source of data once it is there, and settles when synced twice at once', async () => {
    await Promise.all([syncRecommendations(site, NOW), syncRecommendations(site, NOW)])
    const keys = Object.keys(await statuses()).map((key) => key.replace(/^prompt:.*/, 'prompt'))
    expect(keys.sort()).toEqual(['ai-presence', 'mentions-unanswered', 'prompt', 'robots-ai', 'source:producthunt.com'])

    await db.insert(gscConnection).values({ siteId: site.id, encryptedRefreshToken: 'x', status: 'connected' })
    expect((await statuses())['search-low-ctr']).toBe('open')
    // Without the connection nobody can tell, so it is gone and not "solved"
    await db.delete(gscConnection).where(eq(gscConnection.siteId, site.id))
    expect(await statuses()).not.toHaveProperty('search-low-ctr')
  })

  it('closes by itself when the work is done elsewhere', async () => {
    await db.insert(launchKitItem).values({ id: id('l'), projectId, directoryId: 'product-hunt', status: 'submitted' })
    await db.update(mention).set({ status: 'seen' }).where(eq(mention.id, mentionId))
    const row = await rowOf('mentions-unanswered')
    expect(row).toMatchObject({ status: 'done', closedBy: 'data', closedAt: NOW })
    // Submitted, but the answers still name only the competitor there
    expect(await rowOf('source:producthunt.com')).toMatchObject({ status: 'open', rule: 'ai-source-gap' })
  })

  it('keeps dismissed and snoozed ones out of the list, only for its own site', async () => {
    const robots = await rowOf('robots-ai')
    expect(await decideRecommendation(id('other'), robots.id, { status: 'done' }, null as never, NOW)).toBeNull()
    await decideRecommendation(site.id, robots.id, { status: 'dismissed' }, null as never, NOW)
    const presence = await rowOf('ai-presence')
    await decideRecommendation(site.id, presence.id, { status: 'open', snoozeDays: 7 }, null as never, NOW)

    const groups = groupRecommendations(await syncRecommendations(site, NOW), NOW)
    expect(groups.active.map((row) => row.key)).not.toContain('robots-ai')
    expect(groups.snoozed.map((row) => row.key)).toEqual(['ai-presence'])
    expect(groups.closed.map((row) => row.key).sort()).toEqual(['mentions-unanswered', 'robots-ai'])
    const later = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000)
    expect(groupRecommendations(await syncRecommendations(site, later), later).active.map((row) => row.key)).toContain(
      'ai-presence'
    )
  })

  it('calls no model unless it is turned on, and then only for new evidence', async () => {
    const sites = [{ siteId: site.id, organizationId: org }]
    const plain = (await loadWeeklyRecommendations(sites, NOW)).get(site.id)!
    expect(plain.length).toBeGreaterThan(0)
    expect(callOrgLlm).not.toHaveBeenCalled()

    await db.update(marketingSite).set({ aiRecommendations: true }).where(eq(marketingSite.id, site.id))
    callOrgLlm.mockResolvedValue({
      data: {
        items: [
          { id: '1', evidence: 'Start with this one.' },
          { id: '2', evidence: 'It grows by 900%.' },
        ],
      },
    })
    const worded = (await loadWeeklyRecommendations(sites, NOW)).get(site.id)!
    expect(worded.map((item) => item.title)).toEqual(plain.map((item) => item.title))
    expect(worded[0]!.evidence).toBe('Start with this one.')
    expect(worded[1]!.evidence).toBe(plain[1]!.evidence)
    await loadWeeklyRecommendations(sites, NOW)
    expect(callOrgLlm).toHaveBeenCalledTimes(1)

    // New evidence shows the plain text again until it is reworded; a provider that fails changes nothing
    const [first] = groupRecommendations(await syncRecommendations(site, NOW), NOW).week
    await db
      .update(marketingRecommendation)
      .set({ aiEvidenceFor: 'older' })
      .where(eq(marketingRecommendation.id, first!.id))
    callOrgLlm.mockRejectedValue(new Error('down'))
    expect((await loadWeeklyRecommendations(sites, NOW)).get(site.id)![0]!.evidence).toBe(plain[0]!.evidence)
    const rows = groupRecommendations(await syncRecommendations(site, NOW), NOW).week
    expect(serializeRecommendation(rows[0]!).reworded).toBe(false)
    await expect(rewordRecommendations(org, rows)).rejects.toThrow('down')
  })
})
