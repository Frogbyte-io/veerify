import { describe, expect, it } from 'vitest'
import {
  ORGANIZATION_INVITATION_LIMIT,
  ORGANIZATION_MEMBERSHIP_LIMIT,
  checkCancelInvitation,
  checkInvite,
  checkMembershipCapacity,
  checkRemoval,
  checkRoleChange,
  hasRole,
} from '~/server/services/organization-membership-rules'

const code = (denial: { code: string } | null) => denial?.code ?? null

describe('hasRole', () => {
  it('reads comma-separated Better-Auth role lists', () => {
    expect(hasRole('owner', 'owner')).toBe(true)
    expect(hasRole('admin, owner', 'owner')).toBe(true)
    expect(hasRole('member', 'owner')).toBe(false)
    expect(hasRole(null, 'member')).toBe(false)
  })
})

describe('checkInvite', () => {
  it('lets owners invite any role', () => {
    for (const role of ['member', 'admin', 'owner'] as const) {
      expect(checkInvite({ actorRole: 'owner', role })).toBeNull()
    }
  })

  it('lets admins invite members and admins but not owners', () => {
    expect(checkInvite({ actorRole: 'admin', role: 'member' })).toBeNull()
    expect(checkInvite({ actorRole: 'admin', role: 'admin' })).toBeNull()
    expect(checkInvite({ actorRole: 'admin', role: 'owner' })?.statusCode).toBe(403)
  })

  it('refuses plain members', () => {
    expect(checkInvite({ actorRole: 'member', role: 'member' })?.statusCode).toBe(403)
  })
})

describe('checkMembershipCapacity', () => {
  it('enforces the member and pending invitation limits', () => {
    expect(checkMembershipCapacity({ memberCount: 1, pendingInvitationCount: 0 })).toBeNull()
    expect(
      code(checkMembershipCapacity({ memberCount: ORGANIZATION_MEMBERSHIP_LIMIT, pendingInvitationCount: 0 }))
    ).toBe('MEMBERSHIP_LIMIT_REACHED')
    expect(
      code(checkMembershipCapacity({ memberCount: 1, pendingInvitationCount: ORGANIZATION_INVITATION_LIMIT }))
    ).toBe('INVITATION_LIMIT_REACHED')
  })
})

describe('checkCancelInvitation', () => {
  it('keeps owner invitations to owners', () => {
    expect(checkCancelInvitation({ actorRole: 'owner', invitationRole: 'owner' })).toBeNull()
    expect(checkCancelInvitation({ actorRole: 'admin', invitationRole: 'admin' })).toBeNull()
    expect(checkCancelInvitation({ actorRole: 'admin', invitationRole: 'owner' })?.statusCode).toBe(403)
    expect(checkCancelInvitation({ actorRole: 'member', invitationRole: 'member' })?.statusCode).toBe(403)
  })
})

describe('checkRoleChange', () => {
  it('lets an owner promote to owner and demote another owner while one remains', () => {
    expect(checkRoleChange({ actorRole: 'owner', targetRole: 'member', newRole: 'owner', ownerCount: 1 })).toBeNull()
    expect(checkRoleChange({ actorRole: 'owner', targetRole: 'owner', newRole: 'admin', ownerCount: 2 })).toBeNull()
  })

  it('never leaves the workspace without an owner', () => {
    expect(code(checkRoleChange({ actorRole: 'owner', targetRole: 'owner', newRole: 'admin', ownerCount: 1 }))).toBe(
      'LAST_OWNER'
    )
    expect(code(checkRoleChange({ actorRole: 'owner', targetRole: 'owner', newRole: 'member', ownerCount: 1 }))).toBe(
      'LAST_OWNER'
    )
    // Keeping the owner role is not a demotion.
    expect(checkRoleChange({ actorRole: 'owner', targetRole: 'owner', newRole: 'owner', ownerCount: 1 })).toBeNull()
  })

  it('lets admins switch plain members between member and admin only', () => {
    expect(checkRoleChange({ actorRole: 'admin', targetRole: 'member', newRole: 'admin', ownerCount: 1 })).toBeNull()
    expect(checkRoleChange({ actorRole: 'admin', targetRole: 'member', newRole: 'member', ownerCount: 1 })).toBeNull()
    expect(
      checkRoleChange({ actorRole: 'admin', targetRole: 'member', newRole: 'owner', ownerCount: 1 })?.statusCode
    ).toBe(403)
  })

  it('stops admins from touching owners or other admins', () => {
    expect(
      checkRoleChange({ actorRole: 'admin', targetRole: 'owner', newRole: 'member', ownerCount: 3 })?.statusCode
    ).toBe(403)
    expect(
      checkRoleChange({ actorRole: 'admin', targetRole: 'admin', newRole: 'member', ownerCount: 1 })?.statusCode
    ).toBe(403)
  })

  it('refuses plain members', () => {
    expect(
      checkRoleChange({ actorRole: 'member', targetRole: 'member', newRole: 'admin', ownerCount: 1 })?.statusCode
    ).toBe(403)
  })
})

describe('checkRemoval', () => {
  it('lets owners remove anyone but the last owner', () => {
    expect(checkRemoval({ actorRole: 'owner', targetRole: 'member', ownerCount: 1 })).toBeNull()
    expect(checkRemoval({ actorRole: 'owner', targetRole: 'admin', ownerCount: 1 })).toBeNull()
    expect(checkRemoval({ actorRole: 'owner', targetRole: 'owner', ownerCount: 2 })).toBeNull()
    expect(code(checkRemoval({ actorRole: 'owner', targetRole: 'owner', ownerCount: 1 }))).toBe('LAST_OWNER')
  })

  it('lets admins remove plain members only', () => {
    expect(checkRemoval({ actorRole: 'admin', targetRole: 'member', ownerCount: 1 })).toBeNull()
    expect(checkRemoval({ actorRole: 'admin', targetRole: 'admin', ownerCount: 1 })?.statusCode).toBe(403)
    expect(checkRemoval({ actorRole: 'admin', targetRole: 'owner', ownerCount: 2 })?.statusCode).toBe(403)
  })

  it('refuses plain members', () => {
    expect(checkRemoval({ actorRole: 'member', targetRole: 'member', ownerCount: 1 })?.statusCode).toBe(403)
  })
})
