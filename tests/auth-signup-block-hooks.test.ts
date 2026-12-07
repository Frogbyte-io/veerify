import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A member removed by an admin is blocked from rejoining through a signup domain until they are invited back or
 * re-added. Better-Auth's organization hooks lift the block (`lib/auth.ts`).
 */

const clearSignupBlock = vi.hoisted(() => vi.fn(async (_organizationId: string, _userId: string) => undefined))
vi.mock('../server/services/organization-membership', () => ({ clearSignupBlock }))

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
  clearSignupBlock.mockReset()
})

describe('signup block hooks', () => {
  it.each(['afterAcceptInvitation', 'afterAddMember'])(
    '%s clears the block for that workspace and user',
    async (name) => {
      await hooks[name]!(data)
      expect(clearSignupBlock).toHaveBeenCalledWith('org-1', 'u1')
    }
  )

  it('does not fail the request when clearing fails', async () => {
    clearSignupBlock.mockRejectedValueOnce(new Error('db down'))
    await expect(hooks.afterAcceptInvitation!(data)).resolves.toBeUndefined()
  })
})
