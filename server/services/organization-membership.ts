/**
 * Workspace membership changes (invite, cancel invitation, change role, remove member) for browser sessions and
 * personal API keys alike. Better-Auth's organization endpoints only accept a session cookie, so this applies the
 * same rules directly (`server/services/organization-membership-rules.ts`). Every change takes the workspace row
 * `FOR UPDATE` first, so two concurrent requests can never remove or demote the last owner between them.
 */
import { randomUUID } from 'node:crypto'
import { and, count, eq, gt, lte } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { invitation, member, organization, session as sessionTable, user } from '~/server/database/schema/auth'
import { userApiKey } from '~/server/database/schema/credentials'
import { sendOrganizationInvitationEmail } from '~/lib/email'
import { createErrorResponse } from '~/server/utils/response'
import { createLogger } from '~/server/utils/logger'
import { getPublicBaseUrl } from '~/server/utils/device-http'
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
      name: user.name,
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
