import { randomUUID } from 'node:crypto'
import { and, count, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import {
  invitation,
  member,
  organization,
  organizationSignupBlock,
  organizationSignupDomain,
  user,
} from '../../server/database/schema/auth'

/**
 * Claiming signup domains against a real Postgres: only owners/admins with a verified address on the domain may
 * claim it, a domain belongs to one workspace, and the notify setting merges into `organization.settings`.
 */

vi.mock('../../lib/email', () => ({ sendOrganizationInvitationEmail: vi.fn() }))

// Join notifications are fire-and-forget; record them instead of writing rows and pushes.
const notifyUser = vi.hoisted(() => vi.fn(async (_userId: string, _params: Record<string, unknown>) => null))
vi.mock('~/server/utils/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/server/utils/notifications')>()),
  notifyUser,
}))

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

// Route handlers run for real; only the session lookup and rate limit are faked.
type FakeEvent = { userId: string; params: Record<string, string>; body?: unknown }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (event: FakeEvent, name: string) => event.params[name])
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('setResponseStatus', () => undefined)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async (event: FakeEvent) => ({ user: { id: event.userId }, session: { id: `s_${event.userId}` } }),
}))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: async () => undefined, rateLimits: { standard: {} } }))

// Runs after the workspace PUT has read the organization and before it writes, to replay a concurrent write.
const afterOrgRead = vi.hoisted(() => ({ hook: null as null | (() => Promise<unknown>) }))
vi.mock('~/server/utils/organization-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/server/utils/organization-access')>()
  return {
    ...actual,
    requireOrganizationRoleBySlug: async (...args: Parameters<typeof actual.requireOrganizationRoleBySlug>) => {
      const result = await actual.requireOrganizationRoleBySlug(...args)
      await afterOrgRead.hook?.()
      return result
    },
  }
})

async function callRoute(path: string, event: FakeEvent) {
  const mod = await import(/* @vite-ignore */ `../../server/api/${path}`)
  return (mod.default as (e: FakeEvent) => Promise<{ success: boolean; data: any }>)(event)
}

const { addSignupDomain, listSignupDomains, removeSignupDomain, setSignupDomainNotifyAdmins } =
  await import('../../server/services/organization-signup-domains')
const {
  acceptOrganizationInvitation,
  clearSignupBlock,
  findJoinableWorkspace,
  joinWorkspaceByDomain,
  removeOrganizationMember,
} = await import('../../server/services/organization-membership')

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
  // One insert per table: big workspaces (49 seats) stay fast under a loaded parallel run.
  const seats: Seat[] = specs.map((spec, index) => {
    const userId = `orgsd_u_${randomUUID().slice(0, 8)}`
    return { userId, memberId: randomUUID(), email: spec.email ?? `orgsd-${index}-${userId.slice(-8)}@example.com` }
  })
  if (seats.length) {
    await db.insert(user).values(
      seats.map((seat, index) => ({
        id: seat.userId,
        name: `User ${index}`,
        email: seat.email,
        emailVerified: specs[index]!.verified ?? true,
      }))
    )
    userIds.push(...seats.map((seat) => seat.userId))
    await db.insert(member).values(
      seats.map((seat, index) => ({
        id: seat.memberId,
        organizationId: orgId,
        userId: seat.userId,
        role: specs[index]!.role,
      }))
    )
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

describe('POST /api/orgs/{slug}/signup-domains', () => {
  it('lets the service reject a blank domain with INVALID_DOMAIN', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }])
    const slug = orgId.replace('_', '-')
    expect(
      await failure(
        callRoute('orgs/[slug]/signup-domains.post', {
          userId: seats[0]!.userId,
          params: { slug },
          body: { domain: '   ' },
        })
      )
    ).toEqual({ statusCode: 400, code: 'INVALID_DOMAIN' })
  })
})

describe('PUT /api/orgs/{slug} next to the notify switch', () => {
  afterEach(() => {
    afterOrgRead.hook = null
  })

  async function settingsOf(orgId: string) {
    const [row] = await db
      .select({ settings: organization.settings })
      .from(organization)
      .where(eq(organization.id, orgId))
    return row?.settings
  }

  it('keeps a notify switch committed between its read and its write', async () => {
    const { orgId, seats } = await newWorkspace([{ role: 'owner' }], { unrelated: 'keep me' })
    const owner = seats[0]!
    const slug = orgId.replace('_', '-')
    afterOrgRead.hook = () =>
      setSignupDomainNotifyAdmins({ organizationId: orgId, actorId: owner.userId, notifyAdmins: false })

    // An edit that changes no settings.
    await callRoute('orgs/[slug].put', { userId: owner.userId, params: { slug }, body: { name: 'Renamed Co' } })
    expect(await settingsOf(orgId)).toEqual({ unrelated: 'keep me', signupDomainNotifyAdmins: false })

    // An edit that changes another settings key.
    await db
      .update(organization)
      .set({ settings: { unrelated: 'keep me' } })
      .where(eq(organization.id, orgId))
    await callRoute('orgs/[slug].put', {
      userId: owner.userId,
      params: { slug },
      body: { settings: { billingCcEmails: ['Billing@Example.com'] } },
    })
    expect(await settingsOf(orgId)).toEqual({
      unrelated: 'keep me',
      signupDomainNotifyAdmins: false,
      billingCcEmails: ['billing@example.com'],
    })
  })
})

describe('joining by email domain', () => {
  afterEach(() => {
    notifyUser.mockClear()
  })

  let joinCounter = 0

  /** A workspace that claims its own fresh domain. */
  async function claimedWorkspace(specs: SeatSpec[], settings: Record<string, unknown> | null = null) {
    const domain = `join-${++joinCounter}-${suffix}.io`
    const workspace = await newWorkspace(specs, settings)
    await db.insert(organizationSignupDomain).values({ id: randomUUID(), organizationId: workspace.orgId, domain })
    return { ...workspace, domain, slug: workspace.orgId.replace('_', '-') }
  }

  /** Someone who signed up and is in no workspace. */
  async function newSignup(email: string, verified = true, name = 'Jane Doe') {
    const userId = `orgsd_j_${randomUUID().slice(0, 8)}`
    await db.insert(user).values({ id: userId, name, email, emailVerified: verified })
    userIds.push(userId)
    return userId
  }

  async function blocksOf(organizationId: string) {
    return db
      .select({ userId: organizationSignupBlock.userId, createdBy: organizationSignupBlock.createdBy })
      .from(organizationSignupBlock)
      .where(eq(organizationSignupBlock.organizationId, organizationId))
  }

  async function membershipsOf(userId: string) {
    return db
      .select({ organizationId: member.organizationId, role: member.role })
      .from(member)
      .where(eq(member.userId, userId))
  }

  it('offers the workspace to a verified signup on its domain and lets her join as a member', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'member' }])
    const jane = await newSignup(`jane@${ws.domain}`)

    expect(await findJoinableWorkspace(jane)).toEqual({
      id: ws.orgId,
      slug: ws.slug,
      name: 'Signup Co',
      logo: null,
      memberCount: 2,
      requiresVerification: false,
      isFull: false,
    })

    const joined = await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    expect(joined.organization).toEqual({ id: ws.orgId, slug: ws.slug, name: 'Signup Co' })
    expect(await membershipsOf(jane)).toEqual([{ organizationId: ws.orgId, role: 'member' }])

    // Once in, there is nothing left to join.
    expect(await findJoinableWorkspace(jane)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 409,
      code: 'ALREADY_IN_WORKSPACE',
    })
  })

  it('asks an unverified signup to verify and refuses the join', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`, false)

    expect(await findJoinableWorkspace(jane)).toMatchObject({ id: ws.orgId, requiresVerification: true })
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 403,
      code: 'EMAIL_NOT_VERIFIED',
    })
    expect(await membershipsOf(jane)).toEqual([])
  })

  it('refuses someone who is already a member of another workspace', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const elsewhere = await newWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`)
    await db.insert(member).values({ id: randomUUID(), organizationId: elsewhere.orgId, userId: jane, role: 'member' })

    expect(await findJoinableWorkspace(jane)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 409,
      code: 'ALREADY_IN_WORKSPACE',
    })
  })

  it('refuses a workspace that does not claim her domain, an unknown slug and a removed domain', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const other = await claimedWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`)
    const stranger = await newSignup(`someone@unclaimed-${suffix}.io`)

    expect(await findJoinableWorkspace(stranger)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: stranger, slug: ws.slug }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: other.slug }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: `missing-${suffix}` }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })

    await db.delete(organizationSignupDomain).where(eq(organizationSignupDomain.organizationId, ws.orgId))
    expect(await findJoinableWorkspace(jane)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })
  })

  it('accepts her pending invitation to this workspace only', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const other = await newWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`)
    const expiresAt = new Date(Date.now() + 86_400_000)
    const here = randomUUID()
    const there = randomUUID()
    const canceled = randomUUID()
    await db.insert(invitation).values([
      // Stored with different casing: matched case-insensitively.
      {
        id: here,
        organizationId: ws.orgId,
        email: `Jane@${ws.domain.toUpperCase()}`,
        status: 'pending',
        expiresAt,
        inviterId: ws.seats[0]!.userId,
      },
      {
        id: canceled,
        organizationId: ws.orgId,
        email: `jane@${ws.domain}`,
        status: 'canceled',
        expiresAt,
        inviterId: ws.seats[0]!.userId,
      },
      {
        id: there,
        organizationId: other.orgId,
        email: `jane@${ws.domain}`,
        status: 'pending',
        expiresAt,
        inviterId: other.seats[0]!.userId,
      },
    ])

    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })

    const rows = await db
      .select({ id: invitation.id, status: invitation.status })
      .from(invitation)
      .where(inArray(invitation.id, [here, there, canceled]))
    expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
      [here]: 'accepted',
      [there]: 'pending',
      [canceled]: 'canceled',
    })
  })

  it('lets exactly one of two concurrent joins take the last seat', async () => {
    const ws = await claimedWorkspace([
      { role: 'owner' },
      ...Array.from({ length: 48 }, () => ({ role: 'member' as const })),
    ])
    const first = await newSignup(`first@${ws.domain}`)
    const second = await newSignup(`second@${ws.domain}`)
    expect(await findJoinableWorkspace(first)).toMatchObject({ memberCount: 49, isFull: false })

    const results = await Promise.allSettled([
      joinWorkspaceByDomain({ userId: first, slug: ws.slug }),
      joinWorkspaceByDomain({ userId: second, slug: ws.slug }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0]!.reason).toMatchObject({ statusCode: 409, data: { code: 'MEMBERSHIP_LIMIT_REACHED' } })

    const [seats] = await db.select({ value: count() }).from(member).where(eq(member.organizationId, ws.orgId))
    expect(Number(seats?.value)).toBe(50)

    // The full workspace is still shown to the one who lost, marked full; joining keeps refusing.
    const loser = results[0]!.status === 'rejected' ? first : second
    expect(await findJoinableWorkspace(loser)).toMatchObject({ id: ws.orgId, memberCount: 50, isFull: true })
    expect(await failure(joinWorkspaceByDomain({ userId: loser, slug: ws.slug }))).toEqual({
      statusCode: 409,
      code: 'MEMBERSHIP_LIMIT_REACHED',
    })
  })

  it('is not blocked by 100 pending invitations', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const expiresAt = new Date(Date.now() + 86_400_000)
    await db.insert(invitation).values(
      Array.from({ length: 100 }, (_, index) => ({
        id: randomUUID(),
        organizationId: ws.orgId,
        email: `invitee-${index}-${suffix}@example.com`,
        status: 'pending',
        expiresAt,
        inviterId: ws.seats[0]!.userId,
      }))
    )
    const jane = await newSignup(`jane@${ws.domain}`)

    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    expect(await membershipsOf(jane)).toEqual([{ organizationId: ws.orgId, role: 'member' }])
  })

  it('blocks a member removed by an admin until the block is cleared', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }])
    const admin = ws.seats[1]!
    const jane = await newSignup(`jane@${ws.domain}`)
    const { memberId } = await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })

    await removeOrganizationMember({ organizationId: ws.orgId, actorId: admin.userId, memberId })

    expect(await blocksOf(ws.orgId)).toEqual([{ userId: jane, createdBy: admin.userId }])
    expect(await findJoinableWorkspace(jane)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })

    // A direct re-add writes a membership, then Better-Auth's afterAddMember hook clears the block.
    const readded = randomUUID()
    await db.insert(member).values({ id: readded, organizationId: ws.orgId, userId: jane, role: 'member' })
    await clearSignupBlock({ organizationId: ws.orgId, userId: jane, memberId: readded })
    expect(await blocksOf(ws.orgId)).toEqual([])

    // Leaving on her own later does not block, so she can join by domain again.
    await db.delete(member).where(eq(member.id, readded))
    expect(await findJoinableWorkspace(jane)).toMatchObject({ id: ws.orgId })
    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    expect(await membershipsOf(jane)).toEqual([{ organizationId: ws.orgId, role: 'member' }])
  })

  it('keeps the block when the re-added membership was removed before the hook cleared it', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }])
    const admin = ws.seats[1]!
    const jane = await newSignup(`jane@${ws.domain}`)
    const { memberId } = await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    await removeOrganizationMember({ organizationId: ws.orgId, actorId: admin.userId, memberId })

    // A re-add writes a membership; before its after-hook runs, the admin removes her again.
    const readded = randomUUID()
    await db.insert(member).values({ id: readded, organizationId: ws.orgId, userId: jane, role: 'member' })
    await removeOrganizationMember({ organizationId: ws.orgId, actorId: admin.userId, memberId: readded })

    // The delayed hook must not undo that removal.
    await clearSignupBlock({ organizationId: ws.orgId, userId: jane, memberId: readded })
    expect(await blocksOf(ws.orgId)).toEqual([{ userId: jane, createdBy: admin.userId }])
    expect(await findJoinableWorkspace(jane)).toBeNull()
    expect(await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))).toEqual({
      statusCode: 403,
      code: 'NOT_JOINABLE',
    })

    // A membership id from another user or workspace does not clear it either.
    const other = await newWorkspace([{ role: 'owner' }])
    await clearSignupBlock({ organizationId: ws.orgId, userId: jane, memberId: other.seats[0]!.memberId })
    expect(await blocksOf(ws.orgId)).toHaveLength(1)
  })

  it('does not block someone who removes themselves', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`)
    const { memberId } = await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    // Only managers can use the removal route; as a second owner she may remove herself.
    await db.update(member).set({ role: 'owner' }).where(eq(member.id, memberId))

    await removeOrganizationMember({ organizationId: ws.orgId, actorId: jane, memberId })

    const blocks = await db
      .select()
      .from(organizationSignupBlock)
      .where(eq(organizationSignupBlock.organizationId, ws.orgId))
    expect(blocks).toEqual([])
    expect(await findJoinableWorkspace(jane)).toMatchObject({ id: ws.orgId })
  })

  async function invite(
    organizationId: string,
    inviterId: string,
    email: string,
    extra: Partial<typeof invitation.$inferInsert> = {}
  ) {
    const id = randomUUID()
    await db.insert(invitation).values({
      id,
      organizationId,
      email,
      role: 'member',
      status: 'pending',
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId,
      ...extra,
    })
    return id
  }

  async function invitationStatus(id: string) {
    const [row] = await db.select({ status: invitation.status }).from(invitation).where(eq(invitation.id, id))
    return row?.status
  }

  it('accepts an invitation with its role, case-insensitively, and lifts a removal block', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }])
    const admin = ws.seats[1]!
    const jane = await newSignup(`jane@${ws.domain}`)
    const { memberId } = await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    await removeOrganizationMember({ organizationId: ws.orgId, actorId: admin.userId, memberId })
    expect(await blocksOf(ws.orgId)).toHaveLength(1)

    const id = await invite(ws.orgId, admin.userId, `JANE@${ws.domain.toUpperCase()}`, { role: 'admin' })
    const accepted = await acceptOrganizationInvitation({ invitationId: id, userId: jane })
    expect(accepted.organization).toEqual({ id: ws.orgId, slug: ws.slug, name: 'Signup Co' })
    expect(accepted.member).toMatchObject({ organizationId: ws.orgId, userId: jane, role: 'admin' })
    expect(await membershipsOf(jane)).toEqual([{ organizationId: ws.orgId, role: 'admin' }])
    expect(await invitationStatus(id)).toBe('accepted')
    expect(await blocksOf(ws.orgId)).toEqual([])

    // Used once only.
    expect(await failure(acceptOrganizationInvitation({ invitationId: id, userId: jane }))).toEqual({
      statusCode: 404,
      code: 'INVITATION_NOT_FOUND',
    })
  })

  it('refuses unknown, canceled, expired and other people’s invitations', async () => {
    const ws = await newWorkspace([{ role: 'owner' }])
    const owner = ws.seats[0]!.userId
    const email = `jane-${randomUUID().slice(0, 6)}@example.com`
    const jane = await newSignup(email)

    expect(await failure(acceptOrganizationInvitation({ invitationId: randomUUID(), userId: jane }))).toEqual({
      statusCode: 404,
      code: 'INVITATION_NOT_FOUND',
    })
    const canceled = await invite(ws.orgId, owner, email, { status: 'canceled' })
    expect(await failure(acceptOrganizationInvitation({ invitationId: canceled, userId: jane }))).toEqual({
      statusCode: 404,
      code: 'INVITATION_NOT_FOUND',
    })
    const expired = await invite(ws.orgId, owner, email, { expiresAt: new Date(Date.now() - 1000) })
    expect(await failure(acceptOrganizationInvitation({ invitationId: expired, userId: jane }))).toEqual({
      statusCode: 410,
      code: 'INVITATION_EXPIRED',
    })
    const forSomeoneElse = await invite(ws.orgId, owner, `someone-else-${suffix}@example.com`)
    expect(await failure(acceptOrganizationInvitation({ invitationId: forSomeoneElse, userId: jane }))).toEqual({
      statusCode: 403,
      code: 'NOT_INVITATION_RECIPIENT',
    })
    expect(await membershipsOf(jane)).toEqual([])
    expect(await invitationStatus(forSomeoneElse)).toBe('pending')
  })

  it('refuses an invitation for someone already in a workspace, and for a full workspace', async () => {
    const ws = await newWorkspace([{ role: 'owner' }])
    const elsewhere = await newWorkspace([{ role: 'owner' }])
    const taken = elsewhere.seats[0]!
    const id = await invite(ws.orgId, ws.seats[0]!.userId, taken.email)
    expect(await failure(acceptOrganizationInvitation({ invitationId: id, userId: taken.userId }))).toEqual({
      statusCode: 409,
      code: 'EMAIL_ALREADY_IN_ORG',
    })
    expect(await invitationStatus(id)).toBe('pending')

    const full = await newWorkspace([
      { role: 'owner' },
      ...Array.from({ length: 49 }, () => ({ role: 'member' as const })),
    ])
    const email = `jane-full-${suffix}@example.com`
    const jane = await newSignup(email)
    const fullId = await invite(full.orgId, full.seats[0]!.userId, email)
    expect(await failure(acceptOrganizationInvitation({ invitationId: fullId, userId: jane }))).toEqual({
      statusCode: 409,
      code: 'MEMBERSHIP_LIMIT_REACHED',
    })
  })

  it('gives one membership when the same person joins by domain and accepts an invitation at once', async () => {
    for (let round = 0; round < 5; round += 1) {
      const ws = await claimedWorkspace([{ role: 'owner' }])
      const jane = await newSignup(`jane@${ws.domain}`)
      const id = await invite(ws.orgId, ws.seats[0]!.userId, `jane@${ws.domain}`)

      const results = await Promise.allSettled([
        joinWorkspaceByDomain({ userId: jane, slug: ws.slug }),
        acceptOrganizationInvitation({ invitationId: id, userId: jane }),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!
      // The join marks her invitation accepted, so an accept that runs second finds it used.
      expect(['ALREADY_IN_WORKSPACE', 'INVITATION_NOT_FOUND']).toContain(rejected.reason.data.code)
      expect(await membershipsOf(jane)).toHaveLength(1)
    }
  })

  it('gives one membership when the same person joins one workspace and accepts another at once', async () => {
    for (let round = 0; round < 5; round += 1) {
      const ws = await claimedWorkspace([{ role: 'owner' }])
      const other = await newWorkspace([{ role: 'owner' }])
      const jane = await newSignup(`jane@${ws.domain}`)
      const id = await invite(other.orgId, other.seats[0]!.userId, `jane@${ws.domain}`)

      const results = await Promise.allSettled([
        joinWorkspaceByDomain({ userId: jane, slug: ws.slug }),
        acceptOrganizationInvitation({ invitationId: id, userId: jane }),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!
      expect(['ALREADY_IN_WORKSPACE', 'EMAIL_ALREADY_IN_ORG']).toContain(rejected.reason.data.code)
      expect(await membershipsOf(jane)).toHaveLength(1)
    }
  })

  it('lets exactly one of a domain join and an invitation accept take the last seat', async () => {
    const ws = await claimedWorkspace([
      { role: 'owner' },
      ...Array.from({ length: 48 }, () => ({ role: 'member' as const })),
    ])
    const joiner = await newSignup(`joiner@${ws.domain}`)
    const email = `invitee-${suffix}@example.com`
    const invitee = await newSignup(email)
    const id = await invite(ws.orgId, ws.seats[0]!.userId, email)

    const results = await Promise.allSettled([
      joinWorkspaceByDomain({ userId: joiner, slug: ws.slug }),
      acceptOrganizationInvitation({ invitationId: id, userId: invitee }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!
    expect(rejected.reason).toMatchObject({ statusCode: 409, data: { code: 'MEMBERSHIP_LIMIT_REACHED' } })

    const [seats] = await db.select({ value: count() }).from(member).where(eq(member.organizationId, ws.orgId))
    expect(Number(seats?.value)).toBe(50)
  })

  it('leaves no access after an admin removes someone who raced a join and an accept', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }])
    const admin = ws.seats[1]!
    const jane = await newSignup(`jane@${ws.domain}`)
    const id = await invite(ws.orgId, admin.userId, `jane@${ws.domain}`)

    await Promise.allSettled([
      joinWorkspaceByDomain({ userId: jane, slug: ws.slug }),
      acceptOrganizationInvitation({ invitationId: id, userId: jane }),
    ])
    const rows = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, ws.orgId), eq(member.userId, jane)))
    expect(rows).toHaveLength(1)

    await removeOrganizationMember({ organizationId: ws.orgId, actorId: admin.userId, memberId: rows[0]!.id })
    expect(await membershipsOf(jane)).toEqual([])
    expect(await findJoinableWorkspace(jane)).toBeNull()
  })

  it('notifies the owners and admins after the join, by default', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }, { role: 'member' }])
    const jane = await newSignup(`jane@${ws.domain}`)
    notifyUser.mockClear()

    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })

    expect(notifyUser).toHaveBeenCalledTimes(2)
    expect(notifyUser.mock.calls.map(([userId]) => userId).sort()).toEqual(
      [ws.seats[0]!.userId, ws.seats[1]!.userId].sort()
    )
    for (const [, params] of notifyUser.mock.calls) {
      expect(params).toEqual({
        type: 'member_joined',
        title: 'Jane Doe joined Signup Co',
        body: `Signed up with jane@${ws.domain}`,
        link: '/workspace?tab=members',
        actorUserId: jane,
        actorName: 'Jane Doe',
      })
    }
  })

  it('names someone without a name by their email', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`, true, '')
    notifyUser.mockClear()

    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    expect(notifyUser.mock.calls[0]?.[1]).toMatchObject({ title: `jane@${ws.domain} joined Signup Co` })
  })

  it('does not notify when the workspace switched it off', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }, { role: 'admin' }], { signupDomainNotifyAdmins: false })
    const jane = await newSignup(`jane@${ws.domain}`)
    notifyUser.mockClear()

    await joinWorkspaceByDomain({ userId: jane, slug: ws.slug })
    expect(notifyUser).not.toHaveBeenCalled()
  })

  it('does not notify when the join is refused', async () => {
    const ws = await claimedWorkspace([{ role: 'owner' }])
    const jane = await newSignup(`jane@${ws.domain}`, false)
    notifyUser.mockClear()

    await failure(joinWorkspaceByDomain({ userId: jane, slug: ws.slug }))
    expect(notifyUser).not.toHaveBeenCalled()
  })
})
