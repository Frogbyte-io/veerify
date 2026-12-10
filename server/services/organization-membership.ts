/**
 * Workspace membership changes (invite, accept or cancel an invitation, change role, remove member, join by email domain) for
 * browser sessions and personal API keys alike. Better-Auth's organization endpoints only accept a session cookie,
 * so this applies the same rules directly (`server/services/organization-membership-rules.ts`). Every change takes the workspace row
 * `FOR UPDATE` first, so two concurrent requests can never remove or demote the last owner between them.
 */
import { userDisplayName } from '~/server/utils/user-display-name'
import { randomUUID } from 'node:crypto'
import { and, count, eq, gt, lte, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import {
  invitation,
  member,
  organization,
  organizationSignupBlock,
  organizationSignupDomain,
  session as sessionTable,
  user,
} from '~/server/database/schema/auth'
import { userApiKey } from '~/server/database/schema/credentials'
import { sendOrganizationInvitationEmail } from '~/lib/email'
import { createErrorResponse } from '~/server/utils/response'
import { createLogger } from '~/server/utils/logger'
import { getPublicBaseUrl } from '~/server/utils/device-http'
import { notifyUser } from '~/server/utils/notifications'
import {
  ORGANIZATION_INVITATION_EXPIRES_IN_MS,
  checkCancelInvitation,
  checkInvite,
  checkMembershipCapacity,
  checkRemoval,
  checkRoleChange,
  hasRole,
  type MembershipDenial,
  type OrganizationRole,
} from '~/server/services/organization-membership-rules'
import { checkJoinCapacity, emailDomain, readNotifyAdmins } from '~/server/services/organization-signup-domain-rules'

const log = createLogger('organization-membership')

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type MembershipActor = { id: string; name: string | null; email: string }

export type InvitationRecord = typeof invitation.$inferSelect & { emailSent: boolean }

export function deny(denial: MembershipDenial, extra: Record<string, unknown> = {}): never {
  throw createError({
    statusCode: denial.statusCode,
    statusMessage: denial.message,
    data: { ...createErrorResponse(denial.code, denial.message), code: denial.code, ...extra },
  })
}

/** Locks the workspace row and returns it with the actor's membership. Non-members get 403. */
export async function lockWorkspace(tx: Tx, organizationId: string, actorId: string) {
  const [org] = await tx
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('update')
    .limit(1)
  if (!org) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse('NOT_FOUND', 'Organization not found'),
    })
  }

  const [actor] = await tx
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorId)))
    .limit(1)
  if (!actor) {
    deny({ statusCode: 403, code: 'FORBIDDEN', message: 'You are not a member of this organization' })
  }

  return { org, actor }
}

async function countOwners(tx: Tx, organizationId: string): Promise<number> {
  const rows = await tx.select({ role: member.role }).from(member).where(eq(member.organizationId, organizationId))
  return rows.filter((row) => hasRole(row.role, 'owner')).length
}

async function loadTargetMember(tx: Tx, organizationId: string, memberId: string) {
  const [target] = await tx
    .select({
      id: member.id,
      userId: member.userId,
      organizationId: member.organizationId,
      role: member.role,
      name: userDisplayName,
      email: user.email,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
    .limit(1)
  if (!target) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse('NOT_FOUND', 'Member not found in this organization'),
    })
  }
  return target
}

export async function inviteOrganizationMember(params: {
  organizationId: string
  actor: MembershipActor
  email: string
  role: OrganizationRole
  resend?: boolean
}): Promise<InvitationRecord> {
  const email = params.email.trim().toLowerCase()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ORGANIZATION_INVITATION_EXPIRES_IN_MS)

  const { record, organizationName } = await db.transaction(async (tx) => {
    const { org, actor } = await lockWorkspace(tx, params.organizationId, params.actor.id)

    const inviteDenial = checkInvite({ actorRole: actor.role, role: params.role })
    if (inviteDenial) deny(inviteDenial)

    const [existing] = await tx
      .select()
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, org.id),
          eq(invitation.email, email),
          eq(invitation.status, 'pending'),
          // Expired invitations no longer block: a fresh one is created and the expired ones are canceled.
          gt(invitation.expiresAt, now)
        )
      )
      .limit(1)

    if (existing && !params.resend) {
      deny(
        { statusCode: 409, code: 'INVITATION_ALREADY_EXISTS', message: 'This person is already invited.' },
        {
          invitationId: existing.id,
          expiresAt: existing.expiresAt,
          recommendedSteps: ['Use "Send reminder" to resend the invitation or revoke the existing invite first.'],
        }
      )
    }

    // One workspace per person: an existing member of any workspace cannot be invited.
    const [membership] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .where(eq(user.email, email))
      .limit(1)
    if (membership) {
      if (membership.organizationId === org.id) {
        deny({ statusCode: 409, code: 'ALREADY_MEMBER', message: 'This person is already a member of this workspace.' })
      }
      deny(
        {
          statusCode: 409,
          code: 'EMAIL_ALREADY_IN_ORG',
          message: 'This email is already a member of another workspace.',
        },
        {
          recommendedSteps: [
            'Ask the person to leave their current workspace before accepting this invitation.',
            'Or have their workspace admin remove them from the other workspace first.',
            'Once removed, you can re-send the invitation.',
          ],
        }
      )
    }

    if (existing) {
      // Resend keeps the invitation (and its role) and extends it, like Better-Auth's `resend`, so the stored role
      // is the one to authorize: an admin may not reissue an owner invitation.
      const resendDenial = checkInvite({ actorRole: actor.role, role: existing.role as OrganizationRole })
      if (resendDenial) deny(resendDenial)
      const [updated] = await tx
        .update(invitation)
        .set({ expiresAt, updatedAt: now })
        .where(eq(invitation.id, existing.id))
        .returning()
      return { record: updated!, organizationName: org.name }
    }

    const [memberCount] = await tx.select({ value: count() }).from(member).where(eq(member.organizationId, org.id))
    const [pendingCount] = await tx
      .select({ value: count() })
      .from(invitation)
      .where(
        and(eq(invitation.organizationId, org.id), eq(invitation.status, 'pending'), gt(invitation.expiresAt, now))
      )
    const capacityDenial = checkMembershipCapacity({
      memberCount: Number(memberCount?.value ?? 0),
      pendingInvitationCount: Number(pendingCount?.value ?? 0),
    })
    if (capacityDenial) deny(capacityDenial)

    await tx
      .update(invitation)
      .set({ status: 'canceled', updatedAt: now })
      .where(
        and(
          eq(invitation.organizationId, org.id),
          eq(invitation.email, email),
          eq(invitation.status, 'pending'),
          lte(invitation.expiresAt, now)
        )
      )

    const [created] = await tx
      .insert(invitation)
      .values({
        id: randomUUID(),
        organizationId: org.id,
        email,
        role: params.role,
        status: 'pending',
        expiresAt,
        inviterId: params.actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return { record: created!, organizationName: org.name }
  })

  let emailSent = false
  try {
    const result = await sendOrganizationInvitationEmail({
      to: record.email,
      organizationName,
      inviterName: params.actor.name || params.actor.email,
      inviteUrl: `${getPublicBaseUrl()}/accept-invitation?id=${encodeURIComponent(record.id)}`,
      role: record.role,
    })
    // sendEmail reports transport failures as `{ accepted: false }` rather than throwing.
    emailSent = 'accepted' in result && result.accepted === true
    if (!emailSent) log.error('Organization invitation email was not accepted', { invitationId: record.id })
  } catch (error) {
    // The invitation stands and can be resent; never fail the request after the commit.
    log.error('Failed to send organization invitation email', { invitationId: record.id, error })
  }

  return { ...record, emailSent }
}

export async function cancelOrganizationInvitation(params: {
  organizationId: string
  actorId: string
  invitationId: string
}) {
  return db.transaction(async (tx) => {
    const { org, actor } = await lockWorkspace(tx, params.organizationId, params.actorId)

    const [target] = await tx
      .select()
      .from(invitation)
      .where(and(eq(invitation.id, params.invitationId), eq(invitation.organizationId, org.id)))
      .limit(1)
    if (!target) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        data: createErrorResponse('NOT_FOUND', 'Invitation not found in this organization'),
      })
    }

    const denial = checkCancelInvitation({ actorRole: actor.role, invitationRole: target.role })
    if (denial) deny(denial)

    if (target.status !== 'pending') {
      deny({
        statusCode: 409,
        code: 'INVITATION_NOT_PENDING',
        message: `This invitation is already ${target.status}.`,
      })
    }

    const [updated] = await tx
      .update(invitation)
      .set({ status: 'canceled', updatedAt: new Date() })
      .where(eq(invitation.id, target.id))
      .returning()
    return updated!
  })
}

export async function updateOrganizationMemberRole(params: {
  organizationId: string
  actorId: string
  memberId: string
  role: OrganizationRole
}) {
  return db.transaction(async (tx) => {
    const { org, actor } = await lockWorkspace(tx, params.organizationId, params.actorId)
    const target = await loadTargetMember(tx, org.id, params.memberId)

    const denial = checkRoleChange({
      actorRole: actor.role,
      targetRole: target.role,
      newRole: params.role,
      ownerCount: await countOwners(tx, org.id),
    })
    if (denial) deny(denial)

    if (target.role === params.role) return { ...target, previousRole: target.role }

    await tx.update(member).set({ role: params.role, updatedAt: new Date() }).where(eq(member.id, target.id))
    return { ...target, role: params.role, previousRole: target.role }
  })
}

export async function removeOrganizationMember(params: { organizationId: string; actorId: string; memberId: string }) {
  return db.transaction(async (tx) => {
    const { org, actor } = await lockWorkspace(tx, params.organizationId, params.actorId)
    const target = await loadTargetMember(tx, org.id, params.memberId)

    const denial = checkRemoval({
      actorRole: actor.role,
      targetRole: target.role,
      ownerCount: await countOwners(tx, org.id),
    })
    if (denial) deny(denial)

    await tx.delete(member).where(eq(member.id, target.id))

    // Removed by someone else: they may not come back through a signup domain until invited back or re-added
    // (`clearSignupBlock`). Removing yourself is leaving and does not block.
    if (target.userId !== params.actorId) {
      await tx
        .insert(organizationSignupBlock)
        .values({ id: randomUUID(), organizationId: org.id, userId: target.userId, createdBy: params.actorId })
        .onConflictDoNothing({ target: [organizationSignupBlock.organizationId, organizationSignupBlock.userId] })
    }

    // Their sessions and keys must not keep this workspace as the active one.
    const clearedContext = { activeOrganizationId: null, activeProjectId: null, activeProjectScope: null }
    await tx
      .update(sessionTable)
      .set(clearedContext)
      .where(and(eq(sessionTable.userId, target.userId), eq(sessionTable.activeOrganizationId, org.id)))
    await tx
      .update(userApiKey)
      .set(clearedContext)
      .where(and(eq(userApiKey.userId, target.userId), eq(userApiKey.activeOrganizationId, org.id)))

    return target
  })
}

export type JoinableWorkspace = {
  id: string
  slug: string
  name: string
  logo: string | null
  memberCount: number
  requiresVerification: boolean
  /** The workspace is at its member cap: onboarding shows it but cannot join. Joining re-checks under the lock. */
  isFull: boolean
}

const NOT_JOINABLE: MembershipDenial = {
  statusCode: 403,
  code: 'NOT_JOINABLE',
  message: 'You cannot join this workspace with your email address.',
}

/**
 * Locks a workspace row (by slug or id) for someone joining it, by email domain or invitation. Unlike `lockWorkspace`
 * there is no actor check: the joiner is not a member yet. Removing a signup domain or a member takes the same row
 * lock, so a join never races either.
 */
export async function lockWorkspaceForJoin(tx: Tx, key: string | { id: string }) {
  const [org] = await tx
    .select({ id: organization.id, name: organization.name, slug: organization.slug, settings: organization.settings })
    .from(organization)
    .where(typeof key === 'string' ? eq(organization.slug, key) : eq(organization.id, key.id))
    .for('update')
    .limit(1)
  return org ?? null
}

/**
 * Domain join and invitation accept take this lock after the workspace row lock, so two of them for the same user, in
 * the same or different workspaces, run one after the other and the second sees the first one's membership (both
 * refuse a user who is already in a workspace). Creating another workspace is not covered and stays allowed.
 */
async function lockMemberUser(tx: Tx, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`veerify:member-user:${userId}`}, 0))`)
}

type Reader = Tx | typeof db

async function isBlocked(reader: Reader, organizationId: string, userId: string): Promise<boolean> {
  const [row] = await reader
    .select({ id: organizationSignupBlock.id })
    .from(organizationSignupBlock)
    .where(and(eq(organizationSignupBlock.organizationId, organizationId), eq(organizationSignupBlock.userId, userId)))
    .limit(1)
  return Boolean(row)
}

async function hasAnyMembership(reader: Reader, userId: string): Promise<boolean> {
  const [row] = await reader.select({ id: member.id }).from(member).where(eq(member.userId, userId)).limit(1)
  return Boolean(row)
}

/**
 * The workspace this user could join through their email domain, or null: when they are in a workspace already,
 * their domain is not claimed, or they were removed from the claiming workspace. Only ever looks at the user's own
 * address, so it cannot be used to enumerate claimed domains.
 */
export async function findJoinableWorkspace(userId: string): Promise<JoinableWorkspace | null> {
  const [joiner] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  if (!joiner) return null
  if (await hasAnyMembership(db, userId)) return null

  const domain = emailDomain(joiner.email)
  if (!domain) return null

  const [org] = await db
    .select({ id: organization.id, slug: organization.slug, name: organization.name, logo: organization.logo })
    .from(organizationSignupDomain)
    .innerJoin(organization, eq(organizationSignupDomain.organizationId, organization.id))
    .where(eq(organizationSignupDomain.domain, domain))
    .limit(1)
  if (!org?.slug) return null
  if (await isBlocked(db, org.id, userId)) return null

  const [members] = await db.select({ value: count() }).from(member).where(eq(member.organizationId, org.id))
  const memberCount = Number(members?.value ?? 0)
  return {
    id: org.id,
    slug: org.slug,
    name: org.name,
    logo: org.logo ?? null,
    memberCount,
    requiresVerification: joiner.emailVerified !== true,
    isFull: checkJoinCapacity(memberCount) !== null,
  }
}

/**
 * Joins a workspace as a `member` through a claimed email domain. Everything is re-checked under the workspace lock:
 * verified email, no membership anywhere, the domain still claimed by this workspace, no removal block and the member
 * cap (pending invitations do not count). Owners and admins are notified after the commit when the workspace wants it.
 */
export async function joinWorkspaceByDomain(p: {
  userId: string
  slug: string
}): Promise<{ organization: { id: string; slug: string; name: string }; memberId: string }> {
  const joined = await db.transaction(async (tx) => {
    const org = await lockWorkspaceForJoin(tx, p.slug)
    if (!org?.slug) deny(NOT_JOINABLE)
    await lockMemberUser(tx, p.userId)

    const [joiner] = await tx
      .select({ id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, p.userId))
      .for('update')
      .limit(1)
    if (!joiner) deny(NOT_JOINABLE)
    if (joiner.emailVerified !== true) {
      deny({
        statusCode: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email address to join this workspace.',
      })
    }
    if (await hasAnyMembership(tx, joiner.id)) {
      deny({ statusCode: 409, code: 'ALREADY_IN_WORKSPACE', message: 'You are already a member of a workspace.' })
    }

    const domain = emailDomain(joiner.email)
    const [claim] = domain
      ? await tx
          .select({ id: organizationSignupDomain.id })
          .from(organizationSignupDomain)
          .where(and(eq(organizationSignupDomain.domain, domain), eq(organizationSignupDomain.organizationId, org.id)))
          .limit(1)
      : []
    if (!claim || (await isBlocked(tx, org.id, joiner.id))) deny(NOT_JOINABLE)

    const [members] = await tx.select({ value: count() }).from(member).where(eq(member.organizationId, org.id))
    const capacityDenial = checkJoinCapacity(Number(members?.value ?? 0))
    if (capacityDenial) deny(capacityDenial)

    const now = new Date()
    const memberId = randomUUID()
    await tx.insert(member).values({
      id: memberId,
      organizationId: org.id,
      userId: joiner.id,
      role: 'member',
      createdAt: now,
      updatedAt: now,
    })

    // Their pending invitations to this workspace are fulfilled; ones to other workspaces are left alone.
    await tx
      .update(invitation)
      .set({ status: 'accepted', updatedAt: now })
      .where(
        and(
          eq(invitation.organizationId, org.id),
          eq(invitation.status, 'pending'),
          sql`lower(${invitation.email}) = ${joiner.email.toLowerCase()}`
        )
      )

    // The setting is read under the lock, so a switch committed before this join is honoured.
    const adminIds = readNotifyAdmins(org.settings)
      ? (
          await tx
            .select({ userId: member.userId, role: member.role })
            .from(member)
            .where(eq(member.organizationId, org.id))
        )
          .filter((row) => row.userId !== joiner.id && (hasRole(row.role, 'owner') || hasRole(row.role, 'admin')))
          .map((row) => row.userId)
      : []

    return { org: { id: org.id, slug: org.slug, name: org.name }, joiner, memberId, adminIds }
  })

  // Only after the commit, fire-and-forget. `notifyUser` honours each admin's global in-app switch; `member_joined`
  // has no preference key of its own.
  const who = joined.joiner.name || joined.joiner.email
  for (const adminId of joined.adminIds) {
    void notifyUser(adminId, {
      type: 'member_joined',
      title: `${who} joined ${joined.org.name}`,
      body: `Signed up with ${joined.joiner.email}`,
      link: '/workspace?tab=members',
      actorUserId: joined.joiner.id,
      actorName: who,
    })
  }

  return { organization: joined.org, memberId: joined.memberId }
}

/**
 * Lets a removed member join through a signup domain again, after they were re-added (Better-Auth `afterAddMember`
 * in `lib/auth.ts`; an accepted invitation lifts it in `acceptOrganizationInvitation`). That hook runs after the
 * membership is written and outside our lock, so an admin may
 * already have removed that membership again (writing a fresh block). Under the workspace lock, the block is only
 * cleared while the exact membership created by that operation still exists.
 */
export async function clearSignupBlock(p: { organizationId: string; userId: string; memberId: string }): Promise<void> {
  await db.transaction(async (tx) => {
    const [org] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, p.organizationId))
      .for('update')
      .limit(1)
    if (!org) return

    const [current] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.id, p.memberId), eq(member.organizationId, org.id), eq(member.userId, p.userId)))
      .limit(1)
    if (!current) return

    await tx
      .delete(organizationSignupBlock)
      .where(and(eq(organizationSignupBlock.organizationId, org.id), eq(organizationSignupBlock.userId, p.userId)))
  })
}

const INVITATION_NOT_FOUND: MembershipDenial = {
  statusCode: 404,
  code: 'INVITATION_NOT_FOUND',
  message: 'This invitation link is invalid or has already been used.',
}

/**
 * Accepts an invitation for the signed-in user. Better-Auth's own accept route is refused (`beforeAcceptInvitation` in
 * `lib/auth.ts`) because it checks membership and the member cap outside any lock. Here everything is re-checked under
 * the workspace row lock and the per-user lock that domain joins take too: the invitation is pending, unexpired and for
 * this user's address (case-insensitive, like Better-Auth), the user is in no workspace and the workspace has a free
 * seat. The membership, the accepted invitation and the lifted signup block commit together.
 */
export async function acceptOrganizationInvitation(p: { invitationId: string; userId: string }): Promise<{
  organization: { id: string; slug: string | null; name: string }
  member: { id: string; organizationId: string; userId: string; role: string }
}> {
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ organizationId: invitation.organizationId })
      .from(invitation)
      .where(eq(invitation.id, p.invitationId))
      .limit(1)
    if (!found) deny(INVITATION_NOT_FOUND)

    const org = await lockWorkspaceForJoin(tx, { id: found.organizationId })
    if (!org) deny(INVITATION_NOT_FOUND)
    await lockMemberUser(tx, p.userId)

    const [invite] = await tx.select().from(invitation).where(eq(invitation.id, p.invitationId)).limit(1)
    if (!invite || invite.organizationId !== org.id) deny(INVITATION_NOT_FOUND)
    if (invite.status !== 'pending') deny(INVITATION_NOT_FOUND)
    const now = new Date()
    if (invite.expiresAt <= now) {
      deny({
        statusCode: 410,
        code: 'INVITATION_EXPIRED',
        message: 'This invitation has expired. Ask the workspace admin to send a new one.',
      })
    }

    const [invitee] = await tx
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(eq(user.id, p.userId))
      .limit(1)
    if (!invitee || invitee.email.toLowerCase() !== invite.email.toLowerCase()) {
      deny({
        statusCode: 403,
        code: 'NOT_INVITATION_RECIPIENT',
        message: 'This invitation was sent to a different email address.',
      })
    }

    if (await hasAnyMembership(tx, invitee.id)) {
      deny({
        statusCode: 409,
        code: 'EMAIL_ALREADY_IN_ORG',
        message: 'You are already a member of another workspace. Leave it before accepting this invitation.',
      })
    }

    const [members] = await tx.select({ value: count() }).from(member).where(eq(member.organizationId, org.id))
    const capacityDenial = checkJoinCapacity(Number(members?.value ?? 0))
    if (capacityDenial) deny(capacityDenial)

    const created = {
      id: randomUUID(),
      organizationId: org.id,
      userId: invitee.id,
      role: invite.role,
    }
    await tx.insert(member).values({ ...created, createdAt: now, updatedAt: now })
    await tx.update(invitation).set({ status: 'accepted', updatedAt: now }).where(eq(invitation.id, invite.id))
    // Being invited back lifts a removal block for this workspace.
    await tx
      .delete(organizationSignupBlock)
      .where(and(eq(organizationSignupBlock.organizationId, org.id), eq(organizationSignupBlock.userId, invitee.id)))

    return { organization: { id: org.id, slug: org.slug, name: org.name }, member: created }
  })
}
