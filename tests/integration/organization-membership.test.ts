import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { invitation, member, organization, session, user } from '../../server/database/schema/auth'
import { userApiKey } from '../../server/database/schema/credentials'

/**
 * Workspace membership against a real Postgres: the rules the browser and personal API keys share, and the
 * workspace lock that stops two concurrent demotions from leaving a workspace without an owner.
 */

const sendOrganizationInvitationEmail = vi.hoisted(() =>
  vi.fn(async (_options: unknown): Promise<{ accepted: boolean }> => ({ accepted: true }))
)
vi.mock('../../lib/email', () => ({ sendOrganizationInvitationEmail }))

vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

const {
  cancelOrganizationInvitation,
  inviteOrganizationMember,
  removeOrganizationMember,
  updateOrganizationMemberRole,
} = await import('../../server/services/organization-membership')

const suffix = randomUUID().slice(0, 8)
const orgIds: string[] = []
const userIds: string[] = []

type Seat = { userId: string; memberId: string; email: string }

async function newWorkspace(roles: Array<'owner' | 'admin' | 'member'>) {
  const orgId = `orgm_${randomUUID().slice(0, 8)}`
  await db.insert(organization).values({ id: orgId, name: 'Membership Co', slug: orgId.replace('_', '-') })
  orgIds.push(orgId)
  const seats: Seat[] = []
  for (const [index, role] of roles.entries()) {
    const userId = `orgm_u_${randomUUID().slice(0, 8)}`
    const email = `orgm-${index}-${userId.slice(-8)}-${suffix}@example.com`
    await db.insert(user).values({ id: userId, name: `User ${index}`, email })
    userIds.push(userId)
    const memberId = randomUUID()
    await db.insert(member).values({ id: memberId, organizationId: orgId, userId, role })
    seats.push({ userId, memberId, email })
  }
  return { orgId, seats }
}

async function roleOf(memberId: string) {
  const [row] = await db.select({ role: member.role }).from(member).where(eq(member.id, memberId))
  return row?.role ?? null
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

beforeEach(() => {
  sendOrganizationInvitationEmail.mockClear()
})

afterAll(async () => {
  if (orgIds.length) await db.delete(organization).where(inArray(organization.id, orgIds))
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
})

describe('updateOrganizationMemberRole', () => {
  it('lets an owner promote a member to owner and then step down', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'member'])
    const [owner, other] = seats as [Seat, Seat]

    await updateOrganizationMemberRole({
      organizationId: orgId,
      actorId: owner.userId,
      memberId: other.memberId,
      role: 'owner',
    })
    expect(await roleOf(other.memberId)).toBe('owner')

    const result = await updateOrganizationMemberRole({
      organizationId: orgId,
      actorId: owner.userId,
      memberId: owner.memberId,
      role: 'member',
    })
    expect(result.previousRole).toBe('owner')
    expect(await roleOf(owner.memberId)).toBe('member')
  })

  it('refuses to demote the last owner, even themselves', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'member'])
    const [owner] = seats as [Seat]
    expect(
      await failure(
        updateOrganizationMemberRole({
          organizationId: orgId,
          actorId: owner.userId,
          memberId: owner.memberId,
          role: 'admin',
        })
      )
    ).toEqual({ statusCode: 409, code: 'LAST_OWNER' })
    expect(await roleOf(owner.memberId)).toBe('owner')
  })

  it('never lets two owners demote each other at the same time', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'owner'])
    const [a, b] = seats as [Seat, Seat]
    const results = await Promise.allSettled([
      updateOrganizationMemberRole({ organizationId: orgId, actorId: a.userId, memberId: b.memberId, role: 'member' }),
      updateOrganizationMemberRole({ organizationId: orgId, actorId: b.userId, memberId: a.memberId, role: 'member' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    // The loser waited for the lock, then found itself demoted (403) or the other the last owner (409).
    expect([403, 409]).toContain((rejected.reason as { statusCode: number }).statusCode)
    const owners = await db
      .select()
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.role, 'owner')))
    expect(owners).toHaveLength(1)
  })

  it('lets admins promote members to admin but not touch owners or admins', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'admin', 'admin', 'member'])
    const [owner, admin, otherAdmin, plain] = seats as [Seat, Seat, Seat, Seat]

    await updateOrganizationMemberRole({
      organizationId: orgId,
      actorId: admin.userId,
      memberId: plain.memberId,
      role: 'admin',
    })
    expect(await roleOf(plain.memberId)).toBe('admin')

    for (const memberId of [owner.memberId, otherAdmin.memberId]) {
      expect(
        await failure(
          updateOrganizationMemberRole({ organizationId: orgId, actorId: admin.userId, memberId, role: 'member' })
        )
      ).toMatchObject({ statusCode: 403 })
    }
    expect(await roleOf(owner.memberId)).toBe('owner')
  })

  it('refuses plain members and members of other workspaces', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'member'])
    const [owner, plain] = seats as [Seat, Seat]
    const other = await newWorkspace(['owner'])
    const outsider = other.seats[0]!

    expect(
      await failure(
        updateOrganizationMemberRole({
          organizationId: orgId,
          actorId: plain.userId,
          memberId: owner.memberId,
          role: 'member',
        })
      )
    ).toMatchObject({ statusCode: 403 })
    expect(
      await failure(
        updateOrganizationMemberRole({
          organizationId: orgId,
          actorId: outsider.userId,
          memberId: plain.memberId,
          role: 'admin',
        })
      )
    ).toMatchObject({ statusCode: 403 })
    // A member id from another workspace is not found here.
    expect(
      await failure(
        updateOrganizationMemberRole({
          organizationId: orgId,
          actorId: owner.userId,
          memberId: outsider.memberId,
          role: 'admin',
        })
      )
    ).toMatchObject({ statusCode: 404 })
  })
})

describe('removeOrganizationMember', () => {
  it('removes a member and clears their stored workspace context', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'member'])
    const [owner, plain] = seats as [Seat, Seat]
    const sessionId = randomUUID()
    await db.insert(session).values({
      id: sessionId,
      token: randomUUID(),
      userId: plain.userId,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      activeOrganizationId: orgId,
    })
    const keyId = randomUUID()
    await db.insert(userApiKey).values({
      id: keyId,
      userId: plain.userId,
      name: 'agent',
      keyPrefix: 'vfy_usr_x',
      keyHash: randomUUID(),
      activeOrganizationId: orgId,
      activeProjectId: 'p1',
    })

    await removeOrganizationMember({ organizationId: orgId, actorId: owner.userId, memberId: plain.memberId })

    expect(await roleOf(plain.memberId)).toBeNull()
    const [s] = await db.select().from(session).where(eq(session.id, sessionId))
    expect(s?.activeOrganizationId).toBeNull()
    const [k] = await db.select().from(userApiKey).where(eq(userApiKey.id, keyId))
    expect(k?.activeOrganizationId).toBeNull()
    expect(k?.activeProjectId).toBeNull()
  })

  it('never removes the last owner and keeps admins away from owners and admins', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'admin', 'admin', 'member'])
    const [owner, admin, otherAdmin, plain] = seats as [Seat, Seat, Seat, Seat]

    expect(
      await failure(
        removeOrganizationMember({ organizationId: orgId, actorId: owner.userId, memberId: owner.memberId })
      )
    ).toEqual({ statusCode: 409, code: 'LAST_OWNER' })
    for (const memberId of [owner.memberId, otherAdmin.memberId]) {
      expect(
        await failure(removeOrganizationMember({ organizationId: orgId, actorId: admin.userId, memberId }))
      ).toMatchObject({ statusCode: 403 })
    }

    await removeOrganizationMember({ organizationId: orgId, actorId: admin.userId, memberId: plain.memberId })
    expect(await roleOf(plain.memberId)).toBeNull()
  })

  it('lets an owner remove another owner while one remains', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'owner'])
    const [a, b] = seats as [Seat, Seat]
    await removeOrganizationMember({ organizationId: orgId, actorId: a.userId, memberId: b.memberId })
    expect(await roleOf(b.memberId)).toBeNull()
  })
})

describe('inviteOrganizationMember + cancelOrganizationInvitation', () => {
  it('invites, refuses a duplicate, resends, and cancels', async () => {
    const { orgId, seats } = await newWorkspace(['owner'])
    const owner = seats[0]!
    const actor = { id: owner.userId, name: 'Owner', email: owner.email }
    const email = `Invitee-${suffix}@Example.com`

    const created = await inviteOrganizationMember({ organizationId: orgId, actor, email, role: 'admin' })
    expect(created).toMatchObject({ email: email.toLowerCase(), role: 'admin', status: 'pending', emailSent: true })
    expect(sendOrganizationInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: email.toLowerCase(), organizationName: 'Membership Co', role: 'admin' })
    )
    const sent = sendOrganizationInvitationEmail.mock.calls[0]![0] as { inviteUrl: string }
    expect(sent.inviteUrl).toContain(`/accept-invitation?id=${created.id}`)

    expect(
      await failure(inviteOrganizationMember({ organizationId: orgId, actor, email, role: 'member' }))
    ).toMatchObject({
      statusCode: 409,
      code: 'INVITATION_ALREADY_EXISTS',
    })

    const resent = await inviteOrganizationMember({ organizationId: orgId, actor, email, role: 'member', resend: true })
    expect(resent.id).toBe(created.id)
    expect(resent.role).toBe('admin')
    expect(sendOrganizationInvitationEmail).toHaveBeenCalledTimes(2)

    const canceled = await cancelOrganizationInvitation({
      organizationId: orgId,
      actorId: owner.userId,
      invitationId: created.id,
    })
    expect(canceled.status).toBe('canceled')
    expect(
      await failure(
        cancelOrganizationInvitation({ organizationId: orgId, actorId: owner.userId, invitationId: created.id })
      )
    ).toMatchObject({ statusCode: 409, code: 'INVITATION_NOT_PENDING' })
  })

  it('replaces an expired invitation with a fresh one', async () => {
    const { orgId, seats } = await newWorkspace(['owner'])
    const owner = seats[0]!
    const actor = { id: owner.userId, name: null, email: owner.email }
    const email = `expired-${randomUUID().slice(0, 6)}@example.com`
    const first = await inviteOrganizationMember({ organizationId: orgId, actor, email, role: 'member' })
    await db
      .update(invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invitation.id, first.id))

    const second = await inviteOrganizationMember({ organizationId: orgId, actor, email, role: 'member' })
    expect(second.id).not.toBe(first.id)
    const [old] = await db.select().from(invitation).where(eq(invitation.id, first.id))
    expect(old?.status).toBe('canceled')
  })

  it('refuses members of any workspace, owner invites from admins, and non-managers', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'admin', 'member'])
    const [owner, admin, plain] = seats as [Seat, Seat, Seat]
    const other = await newWorkspace(['owner'])
    const ownerActor = { id: owner.userId, name: 'O', email: owner.email }

    expect(
      await failure(
        inviteOrganizationMember({ organizationId: orgId, actor: ownerActor, email: plain.email, role: 'member' })
      )
    ).toMatchObject({ statusCode: 409, code: 'ALREADY_MEMBER' })
    expect(
      await failure(
        inviteOrganizationMember({
          organizationId: orgId,
          actor: ownerActor,
          email: other.seats[0]!.email,
          role: 'member',
        })
      )
    ).toMatchObject({ statusCode: 409, code: 'EMAIL_ALREADY_IN_ORG' })
    expect(
      await failure(
        inviteOrganizationMember({
          organizationId: orgId,
          actor: { id: admin.userId, name: 'A', email: admin.email },
          email: `new-owner-${suffix}@example.com`,
          role: 'owner',
        })
      )
    ).toMatchObject({ statusCode: 403 })
    expect(
      await failure(
        inviteOrganizationMember({
          organizationId: orgId,
          actor: { id: plain.userId, name: 'P', email: plain.email },
          email: `nope-${suffix}@example.com`,
          role: 'member',
        })
      )
    ).toMatchObject({ statusCode: 403 })
  })

  it('keeps owner invitations away from admins', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'admin'])
    const [owner, admin] = seats as [Seat, Seat]
    const inv = await inviteOrganizationMember({
      organizationId: orgId,
      actor: { id: owner.userId, name: 'O', email: owner.email },
      email: `co-owner-${randomUUID().slice(0, 6)}@example.com`,
      role: 'owner',
    })
    expect(
      await failure(
        cancelOrganizationInvitation({ organizationId: orgId, actorId: admin.userId, invitationId: inv.id })
      )
    ).toMatchObject({ statusCode: 403 })
  })

  it('does not let an admin resend an owner invitation', async () => {
    const { orgId, seats } = await newWorkspace(['owner', 'admin'])
    const [owner, admin] = seats as [Seat, Seat]
    const email = `owner-resend-${randomUUID().slice(0, 6)}@example.com`
    const inv = await inviteOrganizationMember({
      organizationId: orgId,
      actor: { id: owner.userId, name: 'O', email: owner.email },
      email,
      role: 'owner',
    })
    expect(
      await failure(
        inviteOrganizationMember({
          organizationId: orgId,
          actor: { id: admin.userId, name: 'A', email: admin.email },
          email,
          role: 'member',
          resend: true,
        })
      )
    ).toMatchObject({ statusCode: 403 })
    const [row] = await db.select().from(invitation).where(eq(invitation.id, inv.id))
    expect(row?.expiresAt.getTime()).toBe(inv.expiresAt.getTime())
  })

  it('reports emailSent false when the transport refuses the message', async () => {
    const { orgId, seats } = await newWorkspace(['owner'])
    const owner = seats[0]!
    sendOrganizationInvitationEmail.mockResolvedValueOnce({ accepted: false })
    const inv = await inviteOrganizationMember({
      organizationId: orgId,
      actor: { id: owner.userId, name: 'O', email: owner.email },
      email: `refused-${randomUUID().slice(0, 6)}@example.com`,
      role: 'member',
    })
    expect(inv.emailSent).toBe(false)
  })

  it('keeps the invitation when the email fails', async () => {
    const { orgId, seats } = await newWorkspace(['owner'])
    const owner = seats[0]!
    sendOrganizationInvitationEmail.mockRejectedValueOnce(new Error('smtp down'))
    const inv = await inviteOrganizationMember({
      organizationId: orgId,
      actor: { id: owner.userId, name: 'O', email: owner.email },
      email: `smtp-${randomUUID().slice(0, 6)}@example.com`,
      role: 'member',
    })
    expect(inv.emailSent).toBe(false)
    const [row] = await db.select().from(invitation).where(eq(invitation.id, inv.id))
    expect(row?.status).toBe('pending')
  })
})
