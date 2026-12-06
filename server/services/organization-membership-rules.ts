/**
 * Pure rules for managing workspace (organization) membership. Shared by the browser UI and personal API keys:
 * both go through `server/services/organization-membership.ts`, which applies these under a per-workspace lock.
 *
 * They mirror Better-Auth's organization plugin (owner protection, last-owner guard, membership limit) plus the
 * stricter rule the members screen has always shown: admins manage plain members only, never other admins or owners.
 */

export const ORGANIZATION_ROLES = ['owner', 'admin', 'member'] as const
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number]

/** Matches `membershipLimit` of the organization plugin in `lib/auth.ts`. */
export const ORGANIZATION_MEMBERSHIP_LIMIT = 50
/** Better-Auth's default `invitationLimit`: pending invitations per workspace. */
export const ORGANIZATION_INVITATION_LIMIT = 100
/** Better-Auth's default `invitationExpiresIn` (48 hours). */
export const ORGANIZATION_INVITATION_EXPIRES_IN_MS = 48 * 60 * 60 * 1000

export type MembershipDenial = {
  statusCode: 400 | 403 | 409
  code: string
  message: string
}

/** Better-Auth stores roles as a comma-separated list; Veerify only ever writes one. */
export function hasRole(roles: string | null | undefined, role: OrganizationRole): boolean {
  return (roles || '')
    .split(',')
    .map((r) => r.trim())
    .includes(role)
}

export function isOrganizationRole(value: unknown): value is OrganizationRole {
  return typeof value === 'string' && (ORGANIZATION_ROLES as readonly string[]).includes(value)
}

function isManager(actorRole: string): boolean {
  return hasRole(actorRole, 'owner') || hasRole(actorRole, 'admin')
}

const NOT_A_MANAGER: MembershipDenial = {
  statusCode: 403,
  code: 'FORBIDDEN',
  message: 'Only workspace owners and admins can manage members.',
}

const ADMIN_MEMBERS_ONLY: MembershipDenial = {
  statusCode: 403,
  code: 'FORBIDDEN',
  message: 'Admins can only manage members. Ask a workspace owner to change admins or owners.',
}

const OWNER_ONLY_ROLE: MembershipDenial = {
  statusCode: 403,
  code: 'FORBIDDEN',
  message: 'Only workspace owners can grant the owner role.',
}

const LAST_OWNER: MembershipDenial = {
  statusCode: 409,
  code: 'LAST_OWNER',
  message: 'A workspace needs at least one owner. Make someone else an owner first.',
}

export function checkInvite(params: { actorRole: string; role: OrganizationRole }): MembershipDenial | null {
  if (!isManager(params.actorRole)) return NOT_A_MANAGER
  if (params.role === 'owner' && !hasRole(params.actorRole, 'owner')) return OWNER_ONLY_ROLE
  return null
}

export function checkMembershipCapacity(params: {
  memberCount: number
  pendingInvitationCount: number
}): MembershipDenial | null {
  if (params.memberCount >= ORGANIZATION_MEMBERSHIP_LIMIT) {
    return {
      statusCode: 409,
      code: 'MEMBERSHIP_LIMIT_REACHED',
      message: `This workspace has reached its limit of ${ORGANIZATION_MEMBERSHIP_LIMIT} members.`,
    }
  }
  if (params.pendingInvitationCount >= ORGANIZATION_INVITATION_LIMIT) {
    return {
      statusCode: 409,
      code: 'INVITATION_LIMIT_REACHED',
      message: `This workspace has reached its limit of ${ORGANIZATION_INVITATION_LIMIT} pending invitations.`,
    }
  }
  return null
}

export function checkCancelInvitation(params: { actorRole: string; invitationRole: string }): MembershipDenial | null {
  if (!isManager(params.actorRole)) return NOT_A_MANAGER
  if (hasRole(params.invitationRole, 'owner') && !hasRole(params.actorRole, 'owner')) return ADMIN_MEMBERS_ONLY
  return null
}

export function checkRoleChange(params: {
  actorRole: string
  targetRole: string
  newRole: OrganizationRole
  /** Owners in the workspace, read under the workspace lock. */
  ownerCount: number
}): MembershipDenial | null {
  const { actorRole, targetRole, newRole, ownerCount } = params
  if (!isManager(actorRole)) return NOT_A_MANAGER

  if (!hasRole(actorRole, 'owner')) {
    // Admins: plain members only, and never to owner.
    if (newRole === 'owner') return OWNER_ONLY_ROLE
    if (hasRole(targetRole, 'owner') || hasRole(targetRole, 'admin')) return ADMIN_MEMBERS_ONLY
    return null
  }

  if (hasRole(targetRole, 'owner') && newRole !== 'owner' && ownerCount <= 1) return LAST_OWNER
  return null
}

export function checkRemoval(params: {
  actorRole: string
  targetRole: string
  ownerCount: number
}): MembershipDenial | null {
  const { actorRole, targetRole, ownerCount } = params
  if (!isManager(actorRole)) return NOT_A_MANAGER

  if (!hasRole(actorRole, 'owner')) {
    if (hasRole(targetRole, 'owner') || hasRole(targetRole, 'admin')) return ADMIN_MEMBERS_ONLY
    return null
  }

  if (hasRole(targetRole, 'owner') && ownerCount <= 1) return LAST_OWNER
  return null
}
