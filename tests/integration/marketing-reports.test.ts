import { randomUUID } from 'node:crypto'
import { and, eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  aiVisibilityAnswer,
  aiVisibilityPrompt,
  aiVisibilityRun,
  marketingEmailSuppression,
  marketingReportRecipient,
  marketingSite,
  marketingTerm,
  marketingUsage,
  mention,
  seoAudit,
  seoIssue,
} from '../../server/database/schema/marketing'
import { EXPORTS, type ExportName } from '../../server/services/marketing/exports/datasets'
import { eraseContact } from '../../server/services/marketing/privacy'
import { loadMarketingReport, loadSharedReport } from '../../server/services/marketing/reports/content'
import { sendMarketingReports } from '../../server/services/marketing/reports/send'
import {
  activeRecipients,
  addRecipient,
  createLink,
  findSharedSite,
  findUnsubscribeTarget,
  loadReportSettings,
  removeRecipient,
  revokeLink,
  saveSchedule,
  unsubscribeUrl,
} from '../../server/services/marketing/reports/store'
import type { CsvValue } from '../../server/utils/csv'

/** CSV exports, the report email and share links (#64). */
const id = (name: string) => `mr_${name}_${randomUUID()}`
const org = id('org')
const [owner, person, outsider] = [id('owner'), id('person'), id('outsider')] as const
const address = (userId: string) => `${userId}@people.example`.toLowerCase()
const site = id('site')
const projectId = id('project')
const at = (value: string) => new Date(`${value}Z`)
/** A Monday; the report is about 21 to 27 December */
const MONDAY = at('2026-12-28T07:10')
const WEEK = { from: at('2026-12-21T00:00'), to: at('2026-12-28T00:00') }
const [auditOld, auditNew] = [id('a1'), id('a2')] as const

const loadProject = async () => (await db.select().from(project).where(eq(project.id, projectId)))[0]!
const siteRef = { id: site, origin: 'https://acme.example' }

async function rowsOf(name: ExportName, filters: Record<string, unknown> = {}) {
  const { filters: schema, rows, header } = EXPORTS[name]
  const load = rows as (site: typeof siteRef, filters: unknown) => AsyncIterable<CsvValue[][]>
  const all: Record<string, CsvValue>[] = []
  for await (const batch of load(siteRef, schema.parse(filters))) {
    for (const row of batch) {
      expect(row).toHaveLength(header.length)
      all.push(Object.fromEntries(header.map((key, index) => [key, row[index]])))
    }
  }
  return all
}

beforeAll(async () => {
  await db.insert(user).values(
    [owner, person, outsider].map((userId) => ({
      id: userId,
      name: userId,
      email: address(userId),
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values({ id: org, name: 'Org', slug: org.toLowerCase(), createdAt: new Date() })
  await db.insert(member).values([
    { id: id('m'), organizationId: org, userId: owner, role: 'owner', createdAt: new Date() },
    { id: id('m'), organizationId: org, userId: person, role: 'member', createdAt: new Date() },
  ])
  await db.insert(project).values({
    id: projectId,
    organizationId: org,
    slug: 'acme',
    name: 'Acme',
    settings: { marketingEnabled: true },
  })
  await db.insert(marketingSite).values({
    id: site,
    projectId,
    origin: siteRef.origin,
    verificationToken: 'secret-verification-token',
    verifiedAt: new Date(),
  })
  const rival = id('rival')
  await db.insert(marketingTerm).values([
    { id: id('b'), siteId: site, kind: 'brand', label: 'Acme' },
    { id: rival, siteId: site, kind: 'competitor', label: 'Rival', competitorDomain: 'rival.example' },
  ])
  const prompts = [id('p1'), id('p2')] as const
  await db.insert(aiVisibilityPrompt).values([
    { id: prompts[0], siteId: site, text: 'Best tool?', tags: ['SEO'] },
    { id: prompts[1], siteId: site, text: '=cmd()', tags: [] },
  ])
  const runs = [
    { id: id('r1'), createdAt: at('2026-12-16T12:00') },
    { id: id('r2'), createdAt: at('2026-12-23T12:00') },
  ]
  await db
    .insert(aiVisibilityRun)
    .values(
      runs.map((run) => ({
        ...run,
        siteId: site,
        trigger: 'manual' as const,
        status: 'done' as const,
        providers: ['openai', 'gemini'],
      }))
    )
  await db.insert(aiVisibilityAnswer).values(
    runs.flatMap((run, week) =>
      prompts.flatMap((promptId, index) =>
        ['openai', 'gemini'].map((provider) => ({
          id: randomUUID(),
          runId: run.id,
          promptId,
          provider,
          model: 'm',
          sample: 1,
          status: 'done' as const,
          answer: 'The whole answer',
          // Named in 1 of 2 prompts the first week and in both the second
          brandMentioned: week === 1 || index === 0,
          brandRank: week === 1 ? 1 : index === 0 ? 2 : null,
          sentimentScore: week === 1 ? 80 : null,
          competitorsMentioned: [{ termId: rival, label: 'Rival', rank: 3 }],
          citations:
            provider === 'gemini'
              ? [{ url: 'https://vertexaisearch.cloud.google.com/x', title: 'g2.com' }]
              : [{ url: 'https://www.rival.example/a?utm_source=x', title: 'A' }],
        }))
      )
    )
  )
  await db.insert(mention).values(
    Array.from({ length: 503 }, (_, index) => ({
      id: id(`men${index}`),
      siteId: site,
      source: 'reddit' as const,
      externalId: String(index),
      url: `https://reddit.example/${index}`,
      title: `Post ${index}`,
      excerpt: 'Text',
      author: 'poster',
      score: index,
      kind: index % 2 ? ('mention' as const) : ('opportunity' as const),
      status: index === 502 ? ('dismissed' as const) : ('new' as const),
      publishedAt: at('2026-12-22T00:00'),
      createdAt: index < 500 ? at('2026-12-22T01:00') : at('2026-12-15T01:00'),
    }))
  )
  await db.insert(seoAudit).values([
    {
      id: auditOld,
      siteId: site,
      trigger: 'manual',
      mode: 'full',
      status: 'done',
      pageLimit: 50,
      score: 70,
      createdAt: at('2026-12-14T00:00'),
    },
    {
      id: auditNew,
      siteId: site,
      trigger: 'manual',
      mode: 'full',
      status: 'done',
      pageLimit: 50,
      score: 75,
      createdAt: at('2026-12-22T00:00'),
    },
  ])
  const issue = (auditId: string, ruleId: string, pageUrl: string | null, severity: string) => ({
    id: randomUUID(),
    auditId,
    ruleId,
    pageUrl,
    severity,
  })
  await db
    .insert(seoIssue)
    .values([
      issue(auditOld, 'noindex', 'https://acme.example/a', 'warning'),
      issue(auditNew, 'noindex', 'https://acme.example/a', 'warning'),
      issue(auditNew, 'noindex', 'https://acme.example/b', 'warning'),
    ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
  await db.delete(user).where(inArray(user.id, [owner, person, outsider]))
})

describe('CSV exports', () => {
  it('has one row per answer, with sources as the page names them', async () => {
    const latest = await rowsOf('answers')
    expect(latest).toHaveLength(4)
    expect(new Set(latest.map((row) => row.Sources))).toEqual(new Set(['g2.com', 'https://rival.example/a']))
    expect(latest[0]!['Competitors named']).toBe('Rival (#3)')
    expect(JSON.stringify(latest)).not.toContain('The whole answer')
  })

  it('follows the filters of the page', async () => {
    expect(await rowsOf('answers', { from: '2026-12-01' })).toHaveLength(8)
    expect(await rowsOf('answers', { from: '2026-12-01', tag: 'seo', provider: 'openai' })).toHaveLength(2)
    const weekly = await rowsOf('weekly', { from: '2026-12-01' })
    expect(weekly.map((row) => [row['Week of'], row.Product, row.Visibility])).toEqual([
      ['2026-12-14', 'Acme', 0.5],
      ['2026-12-14', 'Rival', 1],
      ['2026-12-21', 'Acme', 1],
      ['2026-12-21', 'Rival', 1],
    ])
    const sources = await rowsOf('sources', { provider: 'gemini' })
    expect(sources.map((row) => [row.Level, row.Site])).toEqual([['Site', 'g2.com']])
    expect(await rowsOf('mentions', { status: 'dismissed' })).toHaveLength(1)
  })

  it('reads every mention, over more than one batch and with the same time', async () => {
    const rows = await rowsOf('mentions')
    expect(new Set(rows.map((row) => row.URL)).size).toBe(503)
  })

  it('has the issues of the latest audit, or of another one of the same site', async () => {
    expect((await rowsOf('issues')).map((row) => row.Page)).toEqual([
      'https://acme.example/a',
      'https://acme.example/b',
    ])
    expect(await rowsOf('issues', { auditId: auditOld })).toHaveLength(1)
    expect(await rowsOf('issues', { auditId: 'someone-elses' })).toHaveLength(0)
  })

  it('never has secrets, ids or people of the workspace', async () => {
    for (const name of Object.keys(EXPORTS) as ExportName[]) {
      const text = JSON.stringify(await rowsOf(name))
      for (const secret of ['secret-verification-token', site, org, owner, person, 'people.example']) {
        expect(text, name).not.toContain(secret)
      }
    }
  })
})

describe('report', () => {
  it('compares the period with the one before', async () => {
    const report = await loadMarketingReport(siteRef, WEEK, MONDAY)
    const figures = Object.fromEntries(report.figures.map((item) => [item.id, [item.value, item.change?.text]]))
    expect(figures).toMatchObject({
      visibility: ['100%', '+50 pts'],
      sentiment: ['80', undefined],
      auditScore: ['75', '+5'],
      mentions: ['500', '+497'],
    })
    expect(report.issues).toMatchObject({ total: 1, items: [{ pages: 1 }] })
    expect(report.mentions.items).toHaveLength(5)
    expect(report.isEmpty).toBe(false)
  })

  it('is empty when nothing happened', async () => {
    const quiet = { from: at('2025-01-06T00:00'), to: at('2025-01-13T00:00') }
    expect((await loadMarketingReport(siteRef, quiet, at('2025-01-13T07:00'))).isEmpty).toBe(true)
  })
})

describe('share links', () => {
  const tokenOf = (url: string | null) => url!.split('/').at(-1)!

  it('opens until it is revoked or expires, and shows nothing private', async () => {
    const link = await createLink(site, { name: 'Client', days: 7 }, owner, MONDAY)
    const token = tokenOf(link.url)
    expect(await findSharedSite(token, MONDAY)).toMatchObject({ siteId: site })
    expect(await findSharedSite(token, at('2027-01-04T07:10'))).toBeNull()

    const text = JSON.stringify(await loadSharedReport({ id: site }, MONDAY))
    for (const secret of ['secret-verification-token', site, org, owner, person, 'people.example', '/marketing']) {
      expect(text).not.toContain(secret)
    }

    expect(await revokeLink('another-site', link.id)).toBe(false)
    expect(await findSharedSite(token, MONDAY)).not.toBeNull()
    expect(await revokeLink(site, link.id)).toBe(true)
    expect(await findSharedSite(token, MONDAY)).toBeNull()
  })

  it('stops when Marketing is switched off', async () => {
    const token = tokenOf((await createLink(site, { name: 'Off', days: 7 }, owner, MONDAY)).url)
    await db
      .update(project)
      .set({ settings: { marketingEnabled: false } })
      .where(eq(project.id, projectId))
    expect(await findSharedSite(token, MONDAY)).toBeNull()
    await db
      .update(project)
      .set({ settings: { marketingEnabled: true } })
      .where(eq(project.id, projectId))
    expect(await findSharedSite(token, MONDAY)).not.toBeNull()
  })

  it('shows links and addresses to project admins only', async () => {
    const settings = await loadReportSettings(await loadProject(), site, false, MONDAY)
    expect(settings).toMatchObject({ recipients: null, people: null, links: null })
  })
})

describe('report email', () => {
  type Mail = { to: string; dashboardUrl: string | null; unsubscribeUrl: string }
  const claims = () =>
    db
      .delete(marketingUsage)
      .where(and(eq(marketingUsage.organizationId, org), like(marketingUsage.metric, 'digest:report:%')))
  /** Other sites of a shared test database are not ours to look at */
  const sendAll = async (now: Date, fail = false) => {
    const sent: Mail[] = []
    const send = vi.fn(async (mail: Mail) => {
      if (fail) throw new Error('SMTP is down')
      sent.push(mail)
    })
    await sendMarketingReports({ now }, { send: send as never })
    return sent
  }
  const tokenOf = (recipientId: string) => unsubscribeUrl(recipientId).split('/').at(-1)!

  it('adds people of the project, their address as that person, and outside addresses', async () => {
    const proj = await loadProject()
    const first = await addRecipient(proj, site, { userId: person }, owner)
    expect(await addRecipient(proj, site, { email: address(person).toUpperCase() }, owner)).toBe(first)
    await addRecipient(proj, site, { email: ' Client@Example.com ' }, owner)
    await expect(addRecipient(proj, site, { userId: outsider }, owner)).rejects.toMatchObject({ statusCode: 409 })
    expect((await activeRecipients(proj, site)).map((item) => item.email).sort()).toEqual(
      ['client@example.com', address(person)].sort()
    )
  })

  it('sends a period once, also with two workers', async () => {
    await saveSchedule(site, { enabled: true, frequency: 'weekly' }, at('2026-12-01T00:00'))
    const [a, b] = await Promise.all([sendAll(MONDAY), sendAll(MONDAY)])
    const mails = [...a, ...b]
    expect(mails.map((mail) => mail.to).sort()).toEqual(['client@example.com', address(person)].sort())
    expect(mails.find((mail) => mail.to === 'client@example.com')!.dashboardUrl).toBeNull()
    expect(mails.find((mail) => mail.to === address(person))!.dashboardUrl).toContain('/marketing?project=acme')
    expect(await sendAll(at('2026-12-28T09:10'))).toHaveLength(0)
  })

  it('tries again when no email could be sent', async () => {
    await claims()
    expect(await sendAll(MONDAY, true)).toHaveLength(0)
    expect(await sendAll(at('2026-12-28T08:10'))).toHaveLength(2)
  })

  it('does not send what was due before it was turned on or changed', async () => {
    await claims()
    await saveSchedule(site, { enabled: false, frequency: 'weekly' }, MONDAY)
    await saveSchedule(site, { enabled: true, frequency: 'weekly' }, at('2026-12-28T08:00'))
    expect(await sendAll(at('2026-12-28T09:10'))).toHaveLength(0)
    expect(await sendAll(at('2027-01-04T07:10'))).toHaveLength(2)
  })

  it('leaves out who unsubscribed, and only they can come back', async () => {
    const proj = await loadProject()
    const rows = await db.select().from(marketingReportRecipient).where(eq(marketingReportRecipient.siteId, site))
    const mine = rows.find((row) => row.userId === person)!
    const theirs = rows.find((row) => row.email)!
    for (const row of [mine, theirs]) await (await findUnsubscribeTarget(tokenOf(row.id)))!.unsubscribe()
    expect(await activeRecipients(proj, site)).toEqual([])

    // The outside address is off every list of the workspace; the colleague only off this report
    const suppressed = await db
      .select({ email: marketingEmailSuppression.email })
      .from(marketingEmailSuppression)
      .where(eq(marketingEmailSuppression.organizationId, org))
    expect(suppressed).toEqual([{ email: 'client@example.com' }])

    await expect(removeRecipient(site, mine.id)).rejects.toMatchObject({ statusCode: 409 })
    await expect(addRecipient(proj, site, { userId: person }, owner)).rejects.toMatchObject({ statusCode: 409 })
    expect(await removeRecipient(site, theirs.id)).toBe(true)
    await expect(addRecipient(proj, site, { email: 'client@example.com' }, owner)).rejects.toMatchObject({
      statusCode: 409,
    })
    await addRecipient(proj, site, { userId: person }, person)
    expect(await activeRecipients(proj, site)).toHaveLength(1)
    // An old email of someone who was removed still answers
    expect(await findUnsubscribeTarget(tokenOf(theirs.id))).toMatchObject({ productName: null })
    expect(await findUnsubscribeTarget('nonsense')).toBeNull()
  })

  it('stops for someone who left the project', async () => {
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, projectId))
    expect(await activeRecipients(await loadProject(), site)).toEqual([])
    await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, projectId))
  })

  it('forgets an outside address that is erased', async () => {
    const proj = await loadProject()
    await addRecipient(proj, site, { email: 'gone@example.com' }, owner)
    await eraseContact(org, 'gone@example.com')
    expect((await activeRecipients(proj, site)).map((item) => item.email)).toEqual([address(person)])
  })
})
