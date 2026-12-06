import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The workspace membership routes act for whoever `requireAuth` resolves: a browser session or a personal API key
 * (`vfy_usr_...`) behave the same and reach the shared service with the user id. The rules themselves are covered by
 * `organization-membership-rules.test.ts` and `tests/integration/organization-membership.test.ts`.
 */

const state = vi.hoisted(() => ({
  principal: null as unknown,
  body: {} as unknown,
  params: {} as Record<string, string>,
  status: null as number | null,
}))

const service = vi.hoisted(() => ({
  inviteOrganizationMember: vi.fn(async () => ({ id: 'inv-1', emailSent: true })),
  cancelOrganizationInvitation: vi.fn(async () => ({ id: 'inv-1', status: 'canceled' })),
  updateOrganizationMemberRole: vi.fn(async () => ({ id: 'm-2', role: 'admin', previousRole: 'member' })),
  removeOrganizationMember: vi.fn(async () => ({ id: 'm-2' })),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})

vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: async () => state.principal }))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: async () => undefined, rateLimits: { standard: {} } }))
vi.mock('~/server/utils/organization-access', () => ({
  requireOrganizationFromSlugParam: async () => ({ id: 'org-1', slug: state.params.slug }),
}))
vi.mock('~/server/services/organization-membership', () => service)

const user = { id: 'u1', email: 'owner@example.com', name: 'Owner' }
const keyPrincipal = {
  user,
  session: { id: 'apikey:k1', userId: 'u1' },
  credential: { kind: 'user_api_key', id: 'k1' },
}
const cookieSession = { user, session: { id: 's1', userId: 'u1' } }

type Handler = (event: unknown) => Promise<{ success: boolean; data: unknown }>
const load = async (path: string) => (await import(path)).default as Handler

beforeEach(() => {
  state.body = {}
  state.params = { slug: 'acme' }
  state.status = null
  for (const fn of Object.values(service)) fn.mockClear()
})

describe.each([
  ['personal API key', keyPrincipal],
  ['browser session', cookieSession],
])('workspace membership routes with a %s', (_label, principal) => {
  beforeEach(() => {
    state.principal = principal
  })

  it('POST /api/orgs/{slug}/invitations invites as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/invitations.post')
    state.body = { email: 'new@example.com', role: 'admin' }
    const result = await handler({})
    expect(result).toEqual({ success: true, data: { id: 'inv-1', emailSent: true } })
    expect(state.status).toBe(201)
    expect(service.inviteOrganizationMember).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actor: { id: 'u1', name: 'Owner', email: 'owner@example.com' },
      email: 'new@example.com',
      role: 'admin',
      resend: undefined,
    })
  })

  it('DELETE /api/orgs/{slug}/invitations/{invitationId} cancels as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/invitations/[invitationId].delete')
    state.params.invitationId = 'inv-1'
    await handler({})
    expect(service.cancelOrganizationInvitation).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actorId: 'u1',
      invitationId: 'inv-1',
    })
  })

  it('PATCH /api/orgs/{slug}/members/{memberId} changes the role as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/members/[memberId].patch')
    state.params.memberId = 'm-2'
    state.body = { role: 'owner' }
    await handler({})
    expect(service.updateOrganizationMemberRole).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actorId: 'u1',
      memberId: 'm-2',
      role: 'owner',
    })
  })

  it('DELETE /api/orgs/{slug}/members/{memberId} removes as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/members/[memberId].delete')
    state.params.memberId = 'm-2'
    await handler({})
    expect(service.removeOrganizationMember).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actorId: 'u1',
      memberId: 'm-2',
    })
  })
})

describe('validation', () => {
  beforeEach(() => {
    state.principal = keyPrincipal
  })

  it('rejects an unknown role with 400', async () => {
    const handler = await load('~/server/api/orgs/[slug]/members/[memberId].patch')
    state.params.memberId = 'm-2'
    state.body = { role: 'superuser' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(service.updateOrganizationMemberRole).not.toHaveBeenCalled()
  })

  it('rejects an invalid email with 400', async () => {
    const handler = await load('~/server/api/orgs/[slug]/invitations.post')
    state.body = { email: 'not-an-email' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(service.inviteOrganizationMember).not.toHaveBeenCalled()
  })
})
