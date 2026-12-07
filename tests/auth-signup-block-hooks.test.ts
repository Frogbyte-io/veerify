import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Better-Auth's organization hooks (`lib/auth.ts`): being re-added lifts a signup-domain block for that exact
 * membership, and Better-Auth's own invitation accept is refused (invitations are accepted through
 * POST /api/invitations/{id}/accept, which checks membership under lock).
 */

const membership = vi.hoisted(() => ({
  clearSignupBlock: vi.fn(async (_p: { organizationId: string; userId: string; memberId: string }) => undefined),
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
})

describe('signup block hooks', () => {
  it('afterAddMember clears the block for that exact membership', async () => {
    await hooks.afterAddMember!(data)
    expect(membership.clearSignupBlock).toHaveBeenCalledWith({
      organizationId: 'org-1',
      userId: 'u1',
      memberId: 'm1',
    })
  })

  it('does not fail the request when clearing fails', async () => {
    membership.clearSignupBlock.mockRejectedValueOnce(new Error('db down'))
    await expect(hooks.afterAddMember!(data)).resolves.toBeUndefined()
  })

  it('has no afterAcceptInvitation hook: accepting lifts the block in the same transaction', () => {
    expect(hooks.afterAcceptInvitation).toBeUndefined()
  })
})

describe('beforeAcceptInvitation', () => {
  it('always refuses, pointing at the app', async () => {
    await expect(hooks.beforeAcceptInvitation!(data)).rejects.toMatchObject({
      statusCode: 403,
      body: { code: 'ACCEPT_THROUGH_APP', message: expect.stringContaining('/accept-invitation') },
    })
  })
})
