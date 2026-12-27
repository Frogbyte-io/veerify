import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('createError', createError)
vi.stubGlobal('useRuntimeConfig', () => ({
  domainProvider: 'static-cname',
  public: { appDomain: 'veerify.io', dashboardDomain: 'app.veerify.io', cnameTarget: 'cname.veerify.io' },
}))

/* eslint-disable import/first -- the globals must exist before the services load */
import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project, projectDomain } from '../../server/database/schema/feedback'
import {
  assertProjectDomainAvailable,
  detachProjectDomain,
  persistProjectDomainResult,
} from '../../server/services/domains/domain-repository'
import type { DomainProviderResult } from '../../server/services/domains/provider'
import { StaticCnameDomainProvider } from '../../server/services/domains/providers/static-cname'
import {
  activeStatusDomain,
  connectStatusDomain,
  getStatusDomain,
  removeStatusDomain,
  verifyStatusDomain,
} from '../../server/services/domains/status-domain'
import { findPublicProjectByDomain } from '../../server/utils/project-access'
/* eslint-enable import/first */

const key = randomUUID().slice(0, 8)
const org = `sd_org_${key}`
const [one, two] = [`sd_one_${key}`, `sd_two_${key}`]
const host = (label: string) => `${label}-${key}.acme.com`

const result = (hostname: string, active: boolean): DomainProviderResult => ({
  hostname,
  provider: 'static-cname',
  verified: active,
  status: active ? 'active' : 'dns_required',
  dnsRecords: [{ type: 'CNAME', name: hostname, value: 'cname.veerify.io' }],
  configuredBy: 'CNAME',
  expected: 'cname.veerify.io',
  resolvedTo: [],
  message: null,
})
const verify = vi.spyOn(StaticCnameDomainProvider.prototype, 'verifyProjectDomain')
const release = vi.spyOn(StaticCnameDomainProvider.prototype, 'removeProjectDomain')

beforeAll(async () => {
  await db.insert(organization).values({ id: org, name: 'Status domains', slug: `sd-${key}` })
  await db
    .insert(project)
    .values(
      [one, two].map((id) => ({ id, organizationId: org, slug: id.replaceAll('_', '-'), name: id, isPublic: true }))
    )
})
beforeEach(async () => {
  await db.delete(projectDomain).where(inArray(projectDomain.projectId, [one, two]))
  await db.update(project).set({ customDomain: null }).where(eq(project.organizationId, org))
  release.mockClear()
})
afterAll(async () => {
  await db.delete(project).where(eq(project.organizationId, org))
  await db.delete(organization).where(eq(organization.id, org))
})

describe('status page domain', () => {
  it('connects, goes live after a check and is removed', async () => {
    const row = await connectStatusDomain(one, ` ${host('Status')}. `)
    expect(row).toMatchObject({ hostname: host('status'), kind: 'status_page', status: 'dns_required' })
    expect(row.isPrimary).toBe(false)
    expect(await activeStatusDomain(one)).toBeNull()
    expect(await findPublicProjectByDomain(host('status'))).toBeNull()

    verify.mockResolvedValueOnce(result(host('status'), true))
    expect((await verifyStatusDomain(one)).activatedAt).not.toBeNull()
    expect(await activeStatusDomain(one)).toBe(host('status'))
    expect(await findPublicProjectByDomain(host('status'))).toMatchObject({
      project: { id: one, customDomain: null },
      domainKind: 'status_page',
    })

    await removeStatusDomain(one)
    expect(await getStatusDomain(one)).toBeNull()
    expect(await findPublicProjectByDomain(host('status'))).toBeNull()
    expect(release).toHaveBeenCalledTimes(1)
    await expect(verifyStatusDomain(one)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('replaces the previous domain and releases it', async () => {
    await connectStatusDomain(one, host('old'))
    await connectStatusDomain(one, host('new'))
    expect((await getStatusDomain(one))?.hostname).toBe(host('new'))
    expect(release.mock.calls.map(([input]) => input.hostname)).toEqual([host('old')])
    // The released name is free for another project
    expect(await connectStatusDomain(two, host('old'))).toMatchObject({ projectId: two, status: 'dns_required' })
  })

  it('keeps one domain when two are connected at once', async () => {
    await Promise.all([connectStatusDomain(one, host('a')), connectStatusDomain(one, host('b'))])
    const rows = await db.select().from(projectDomain).where(eq(projectDomain.projectId, one))
    expect(rows.filter((r) => r.status !== 'detached')).toHaveLength(1)
  })

  it('never shares a hostname with another project or with the public site', async () => {
    await connectStatusDomain(two, host('theirs'))
    await expect(connectStatusDomain(one, host('theirs'))).rejects.toMatchObject({ statusCode: 409 })
    await expect(assertProjectDomainAvailable(host('theirs'), two)).rejects.toMatchObject({ statusCode: 409 })

    await db
      .update(project)
      .set({ customDomain: host('hub') })
      .where(eq(project.id, one))
    await persistProjectDomainResult(one, result(host('hub'), true))
    await expect(connectStatusDomain(one, host('hub'))).rejects.toMatchObject({ statusCode: 409 })
    await expect(connectStatusDomain(one, 'app.veerify.io')).rejects.toMatchObject({ statusCode: 400 })

    // Saving the site's domain leaves the status page's alone, and the other way round
    await connectStatusDomain(one, host('status'))
    await persistProjectDomainResult(one, result(host('hub'), true))
    expect((await getStatusDomain(one))?.hostname).toBe(host('status'))
    expect(await findPublicProjectByDomain(host('hub'))).toMatchObject({ domainKind: 'custom_subdomain' })
  })

  it('lets a former status domain become the site domain', async () => {
    await connectStatusDomain(one, host('swap'))
    await removeStatusDomain(one)
    await assertProjectDomainAvailable(host('swap'), one)
    await persistProjectDomainResult(one, result(host('swap'), true))
    expect(await findPublicProjectByDomain(host('swap'))).toMatchObject({ domainKind: 'custom_subdomain' })
    expect(await getStatusDomain(one)).toBeNull()
    await detachProjectDomain(one, host('swap'))
    expect((await connectStatusDomain(one, host('swap'))).kind).toBe('status_page')
  })
})
