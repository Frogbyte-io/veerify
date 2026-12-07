import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization, organizationSignupDomain, user } from '../../server/database/schema/auth'

/**
 * Claiming signup domains against a real Postgres: only owners/admins with a verified address on the domain may
 * claim it, a domain belongs to one workspace, and the notify setting merges into `organization.settings`.
 */

vi.mock('../../lib/email', () => ({ sendOrganizationInvitationEmail: vi.fn() }))

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const { addSignupDomain, listSignupDomains, removeSignupDomain, setSignupDomainNotifyAdmins } =
  await import('../../server/services/organization-signup-domains')

// The domain column is unique across all workspaces, so every run claims its own domains.
const suffix = randomUUID().slice(0, 8)
const frogbyte = `frogbyte-${suffix}.io`
const orgIds: string[] = []
const userIds: string[] = []

type Seat = { userId: string; memberId: string; email: string }
type SeatSpec = { role: 'owner' | 'admin' | 'member'; email?: string; verified?: boolean }

async function newWorkspace(specs: SeatSpec[], settings: Record<string, unknown> | null = null) {
  const orgId = `orgsd_${randomUUID().slice(0, 8)}`
  await db.insert(organization).values({ id: orgId, name: 'Signup Co', slug: orgId.replace('_', '-'), settings })
  orgIds.push(orgId)
  const seats: Seat[] = []
  for (const [index, spec] of specs.entries()) {
    const userId = `orgsd_u_${randomUUID().slice(0, 8)}`
    const email = spec.email ?? `orgsd-${index}-${userId.slice(-8)}@example.com`
    await db.insert(user).values({ id: userId, name: `User ${index}`, email, emailVerified: spec.verified ?? true })
    userIds.push(userId)
    const memberId = randomUUID()
    await db.insert(member).values({ id: memberId, organizationId: orgId, userId, role: spec.role })
    seats.push({ userId, memberId, email })
  }
  return { orgId, seats }
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise
    return null
  } catch (error) {
    const e = error as { statusCode?: number; data?: { code?: string } }
    return { statusCode: e.statusCode, code: e.data?.code }
  }
}

afterAll(async () => {
  if (orgIds.length) await db.delete(organization).where(inArray(organization.id, orgIds))
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

describe('addSignupDomain', () => {
  it('lets an admin with a verified address claim their own domain, normalised', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }, { role: 'admin', email: `a@${frogbyte}` }])
    const admin = seats[1]!

    const record = await addSignupDomain({
      organizationId: orgId,
      actor: { id: admin.userId },
      domain: `  FrogByte-${suffix}.IO `,
    })
    expect(record).toMatchObject({ domain: frogbyte, createdBy: { id: admin.userId, name: 'User 1' } })

    const rows = await db
      .select()
      .from(organizationSignupDomain)
      .where(eq(organizationSignupDomain.organizationId, orgId))
    expect(rows.map((row) => row.domain)).toEqual([frogbyte])

    const listed = await listSignupDomains({ organizationId: orgId, actorId: admin.userId })
    expect(listed.domains).toEqual([record])

    // Claiming it again, even in the same workspace, is a conflict.
    expect(
      await failure(addSignupDomain({ organizationId: orgId, actor: { id: admin.userId }, domain: frogbyte }))
    ).toEqual({ statusCode: 409, code: 'DOMAIN_ALREADY_CLAIMED' })

    // Another workspace cannot take it either.
    const other = await newWorkspace([{ role: 'owner', email: `b@${frogbyte}` }])
    expect(
      await failure(
        addSignupDomain({ organizationId: other.orgId, actor: { id: other.seats[0]!.userId }, domain: frogbyte })
      )
    ).toEqual({ statusCode: 409, code: 'DOMAIN_ALREADY_CLAIMED' })
  })

  it('refuses a domain that is not the actor’s own', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner', email: `a@mine-${suffix}.io` }])
    expect(
      await failure(addSignupDomain({ organizationId: orgId, actor: { id: seats[0]!.userId }, domain: 'acme.com' }))
    ).toEqual({ statusCode: 403, code: 'DOMAIN_NOT_YOURS' })
  })

  it('refuses an admin whose address is not verified', async () => {
    const domain = `unverified-${suffix}.io`
    const { orgId, seats } = await newWorkspace([{ role: 'admin', email: `a@${domain}`, verified: false }])
    expect(await failure(addSignupDomain({ organizationId: orgId, actor: { id: seats[0]!.userId }, domain }))).toEqual({
      statusCode: 403,
      code: 'DOMAIN_NOT_YOURS',
    })
  })

  it('refuses plain members and non-members', async () => {
    const domain = `members-${suffix}.io`
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }, { role: 'member', email: `m@${domain}` }])
    const plain = seats[1]!
    expect(await failure(addSignupDomain({ organizationId: orgId, actor: { id: plain.userId }, domain }))).toEqual({
      statusCode: 403,
      code: 'FORBIDDEN',
    })
    expect(await failure(listSignupDomains({ organizationId: orgId, actorId: plain.userId }))).toEqual({
      statusCode: 403,
      code: 'FORBIDDEN',
    })

    const outsider = await newWorkspace([{ role: 'owner', email: `o@${domain}` }])
    expect(
      await failure(addSignupDomain({ organizationId: orgId, actor: { id: outsider.seats[0]!.userId }, domain }))
    ).toEqual({ statusCode: 403, code: 'FORBIDDEN' })
  })

  it('refuses invalid domains', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }])
    expect(
      await failure(addSignupDomain({ organizationId: orgId, actor: { id: seats[0]!.userId }, domain: 'localhost' }))
    ).toEqual({ statusCode: 400, code: 'INVALID_DOMAIN' })
  })

  it('stops at the domain limit', async () => {
    const domain = `eleventh-${suffix}.io`
    const { orgId, seats } = await newWorkspace([{ role: 'owner', email: `a@${domain}` }])
    await db.insert(organizationSignupDomain).values(
      Array.from({ length: 10 }, (_, index) => ({
        id: randomUUID(),
        organizationId: orgId,
        domain: `seed-${index}-${suffix}.io`,
      }))
    )
    expect(await failure(addSignupDomain({ organizationId: orgId, actor: { id: seats[0]!.userId }, domain }))).toEqual({
      statusCode: 409,
      code: 'SIGNUP_DOMAIN_LIMIT_REACHED',
    })
  })
})

describe('removeSignupDomain', () => {
  it('removes a domain of this workspace and 404s for another workspace’s', async () => {
    const domain = `remove-${suffix}.io`
    const { orgId, seats } = await newWorkspace([{ role: 'owner', email: `a@${domain}` }])
    const owner = seats[0]!
    const record = await addSignupDomain({ organizationId: orgId, actor: { id: owner.userId }, domain })

    const other = await newWorkspace([{ role: 'owner' }])
    expect(
      await failure(
        removeSignupDomain({ organizationId: other.orgId, actorId: other.seats[0]!.userId, domainId: record.id })
      )
    ).toMatchObject({ statusCode: 404 })

    expect(await removeSignupDomain({ organizationId: orgId, actorId: owner.userId, domainId: record.id })).toEqual({
      id: record.id,
    })
    expect((await listSignupDomains({ organizationId: orgId, actorId: owner.userId })).domains).toEqual([])
  })
})

describe('notify admins setting', () => {
  it('defaults to true when the workspace has no settings', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }], null)
    expect(await listSignupDomains({ organizationId: orgId, actorId: seats[0]!.userId })).toEqual({
      domains: [],
      notifyAdmins: true,
    })
  })

  it('merges into existing settings without dropping other keys', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'admin' }], { unrelated: 'keep me' })
    const admin = seats[0]!
    expect(
      await setSignupDomainNotifyAdmins({ organizationId: orgId, actorId: admin.userId, notifyAdmins: false })
    ).toEqual({ notifyAdmins: false })

    const [row] = await db
      .select({ settings: organization.settings })
      .from(organization)
      .where(eq(organization.id, orgId))
    expect(row?.settings).toEqual({ unrelated: 'keep me', signupDomainNotifyAdmins: false })
    expect((await listSignupDomains({ organizationId: orgId, actorId: admin.userId })).notifyAdmins).toBe(false)
  })

  it('refuses plain members', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }, { role: 'member' }])
    expect(
      await failure(
        setSignupDomainNotifyAdmins({ organizationId: orgId, actorId: seats[1]!.userId, notifyAdmins: false })
      )
    ).toEqual({ statusCode: 403, code: 'FORBIDDEN' })
  })
})
