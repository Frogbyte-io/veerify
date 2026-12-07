import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Better-Auth's organization hooks (`lib/auth.ts`): being invited back or re-added lifts a signup-domain block for
 * that exact membership, and someone already in a workspace cannot accept an invitation to another.
 */

const membership = vi.hoisted(() => ({
  clearSignupBlock: vi.fn(async (_p: { organizationId: string; userId: string; memberId: string }) => undefined),
  isInAnyWorkspace: vi.fn(async (_userId: string) => false),
}))
vi.mock('../server/services/organization-membership', () => membership)

type Hooks = Record<string, (data: unknown) => Promise<void>>

let hooks: Hooks

// Loading the Better-Auth config is slow under a full parallel run; do it once with room to spare.
beforeAll(async () => {
  const { auth } = await import('../lib/auth')
  const plugin = (auth.options.plugins as Array<{ id: string; options?: { organizationHooks?: Hooks } }>).find(
    (p) => p.id === 'organization'
  )
  hooks = plugin!.options!.organizationHooks!
}, 60_000)

const data = { organization: { id: 'org-1' }, user: { id: 'u1' }, member: { id: 'm1' }, invitation: { id: 'i1' } }

beforeEach(() => {
  membership.clearSignupBlock.mockReset()
  membership.isInAnyWorkspace.mockReset()
  membership.isInAnyWorkspace.mockResolvedValue(false)
})

describe('signup block hooks', () => {
  it.each(['afterAcceptInvitation', 'afterAddMember'])(
    '%s clears the block for that exact membership',
    async (name) => {
      await hooks[name]!(data)
      expect(membership.clearSignupBlock).toHaveBeenCalledWith({
        organizationId: 'org-1',
        userId: 'u1',
        memberId: 'm1',
      })
    }
  )

  it('does not fail the request when clearing fails', async () => {
    membership.clearSignupBlock.mockRejectedValueOnce(new Error('db down'))
    await expect(hooks.afterAcceptInvitation!(data)).resolves.toBeUndefined()
  })
})

describe('beforeAcceptInvitation', () => {
  it('lets someone in no workspace accept', async () => {
    await expect(hooks.beforeAcceptInvitation!(data)).resolves.toBeUndefined()
    expect(membership.isInAnyWorkspace).toHaveBeenCalledWith('u1')
  })

  it('refuses someone who is already in a workspace', async () => {
    membership.isInAnyWorkspace.mockResolvedValueOnce(true)
    await expect(hooks.beforeAcceptInvitation!(data)).rejects.toMatchObject({
      statusCode: 409,
      body: { code: 'EMAIL_ALREADY_IN_ORG', message: expect.stringContaining('already a member of another workspace') },
    })
  })
})
