import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Joining a workspace by email domain and accepting an invitation are for browser sessions only: a personal API key
 * (`vfy_usr_...`) gets 403 from `requireInteractiveSession`. Both commit the membership before switching the session
 * to the workspace, so a failed switch still reports success. The rules themselves are covered by
 * `tests/integration/organization-signup-domains.test.ts`.
 */

const state = vi.hoisted(() => ({
  principal: null as unknown,
  body: {} as unknown,
  params: {} as Record<string, string>,
  requestHeaders: {} as Record<string, string>,
}))

const service = vi.hoisted(() => ({
  findJoinableWorkspace: vi.fn(async () => ({
    id: 'org-9',
    slug: 'acme',
    name: 'Acme',
    logo: null,
    memberCount: 3,
    requiresVerification: false,
    isFull: false,
  })),
  joinWorkspaceByDomain: vi.fn(async () => ({
    organization: { id: 'org-9', slug: 'acme', name: 'Acme' },
    memberId: 'm-1',
  })),
  acceptOrganizationInvitation: vi.fn(async () => ({
    organization: { id: 'org-9', slug: 'acme', name: 'Acme' },
    member: { id: 'm-2', organizationId: 'org-9', userId: 'u1', role: 'admin' },
  })),
}))

const context = vi.hoisted(() => ({
  setActiveOrganizationForSession: vi.fn(async () => null as unknown),
  contextTargetFor: vi.fn(() => ({ kind: 'session', sessionId: 's1' })),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('getRequestURL', () => new URL('http://req.example/api/onboarding/join'))
vi.stubGlobal('getHeader', (_event: unknown, name: string) => state.requestHeaders[name])

vi.mock('~/server/utils/auth-middleware', () => ({
  requireInteractiveSession: async () => {
    const principal = state.principal as { credential?: unknown }
    if (principal.credential) {
      throw Object.assign(new Error('Forbidden'), { statusCode: 403, statusMessage: 'Forbidden' })
    }
    return principal
  },
}))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: async () => undefined, rateLimits: { standard: {} } }))
vi.mock('~/server/services/organization-membership', () => service)
vi.mock('~/server/utils/project-context', () => context)
vi.mock('~/server/utils/project-summary', () => ({ toProjectSummary: (p: { id: string }) => ({ id: p.id }) }))

const user = { id: 'u1', email: 'jane@frogbyte.io', name: 'Jane' }
const keyPrincipal = {
  user,
  session: { id: 'apikey:k1', userId: 'u1' },
  credential: { kind: 'user_api_key', id: 'k1' },
}
const cookieSession = { user, session: { id: 's1', userId: 'u1' } }

type Handler = (event: unknown) => Promise<{ success: boolean; data: unknown }>
const load = async (path: string) => (await import(path)).default as Handler

beforeEach(() => {
  state.requestHeaders = {}
  state.body = {}
  state.params = {}
  for (const fn of [...Object.values(service), ...Object.values(context)]) fn.mockClear()
})

describe('with a personal API key', () => {
  beforeEach(() => {
    state.principal = keyPrincipal
  })

  it('GET /api/onboarding/joinable-workspace is 403', async () => {
    const handler = await load('~/server/api/onboarding/joinable-workspace.get')
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403 })
    expect(service.findJoinableWorkspace).not.toHaveBeenCalled()
  })

  it('POST /api/onboarding/join is 403', async () => {
    const handler = await load('~/server/api/onboarding/join.post')
    state.body = { slug: 'acme' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403 })
    expect(service.joinWorkspaceByDomain).not.toHaveBeenCalled()
    expect(context.setActiveOrganizationForSession).not.toHaveBeenCalled()
  })

  it('POST /api/invitations/{id}/accept is 403', async () => {
    const handler = await load('~/server/api/invitations/[id]/accept.post')
    state.params = { id: 'inv-1' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403 })
    expect(service.acceptOrganizationInvitation).not.toHaveBeenCalled()
  })
})

describe('with a browser session', () => {
  beforeEach(() => {
    state.principal = cookieSession
  })

  it('GET /api/onboarding/joinable-workspace looks up the caller', async () => {
    const handler = await load('~/server/api/onboarding/joinable-workspace.get')
    const result = await handler({})
    expect(service.findJoinableWorkspace).toHaveBeenCalledWith('u1')
    expect(result).toEqual({
      success: true,
      data: {
        workspace: {
          id: 'org-9',
          slug: 'acme',
          name: 'Acme',
          logo: null,
          memberCount: 3,
          requiresVerification: false,
          isFull: false,
        },
      },
    })
  })

  it('GET /api/onboarding/joinable-workspace returns null when there is nothing to join', async () => {
    service.findJoinableWorkspace.mockResolvedValueOnce(null as never)
    const handler = await load('~/server/api/onboarding/joinable-workspace.get')
    expect(await handler({})).toEqual({ success: true, data: { workspace: null } })
  })

  it('POST /api/onboarding/join joins, then makes the workspace active', async () => {
    context.setActiveOrganizationForSession.mockResolvedValueOnce({ id: 'p-1' })
    const handler = await load('~/server/api/onboarding/join.post')
    state.body = { slug: 'acme' }
    const result = await handler({})

    expect(service.joinWorkspaceByDomain).toHaveBeenCalledWith({ userId: 'u1', slug: 'acme' })
    expect(context.setActiveOrganizationForSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', organizationId: 'org-9' })
    )
    expect(service.joinWorkspaceByDomain.mock.invocationCallOrder[0]).toBeLessThan(
      context.setActiveOrganizationForSession.mock.invocationCallOrder[0]!
    )
    expect(result).toEqual({
      success: true,
      data: { organization: { id: 'org-9', slug: 'acme', name: 'Acme' }, project: { id: 'p-1' } },
    })
  })

  it('POST /api/onboarding/join without a slug is 400', async () => {
    const handler = await load('~/server/api/onboarding/join.post')
    state.body = {}
    state.params = {}
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(service.joinWorkspaceByDomain).not.toHaveBeenCalled()
  })

  it('POST /api/onboarding/join does not switch workspace when the join is refused', async () => {
    service.joinWorkspaceByDomain.mockRejectedValueOnce(
      Object.assign(new Error('Forbidden'), { statusCode: 403, data: { code: 'NOT_JOINABLE' } }) as never
    )
    const handler = await load('~/server/api/onboarding/join.post')
    state.body = { slug: 'acme' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403, data: { code: 'NOT_JOINABLE' } })
    expect(context.setActiveOrganizationForSession).not.toHaveBeenCalled()
  })

  it('POST /api/onboarding/join still succeeds when switching to the workspace fails', async () => {
    context.setActiveOrganizationForSession.mockRejectedValueOnce(new Error('db hiccup'))
    const handler = await load('~/server/api/onboarding/join.post')
    state.body = { slug: 'acme' }
    expect(await handler({})).toEqual({
      success: true,
      data: { organization: { id: 'org-9', slug: 'acme', name: 'Acme' }, project: null },
    })
    expect(service.joinWorkspaceByDomain).toHaveBeenCalledTimes(1)
  })

  it('POST /api/invitations/{id}/accept accepts, then makes the workspace active', async () => {
    context.setActiveOrganizationForSession.mockResolvedValueOnce({ id: 'p-1' })
    const handler = await load('~/server/api/invitations/[id]/accept.post')
    state.params = { id: 'inv-1' }
    const result = await handler({})

    expect(service.acceptOrganizationInvitation).toHaveBeenCalledWith({ invitationId: 'inv-1', userId: 'u1' })
    expect(context.setActiveOrganizationForSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', organizationId: 'org-9' })
    )
    expect(service.acceptOrganizationInvitation.mock.invocationCallOrder[0]).toBeLessThan(
      context.setActiveOrganizationForSession.mock.invocationCallOrder[0]!
    )
    expect(result).toEqual({
      success: true,
      data: {
        organization: { id: 'org-9', slug: 'acme', name: 'Acme' },
        member: { id: 'm-2', organizationId: 'org-9', userId: 'u1', role: 'admin' },
        project: { id: 'p-1' },
      },
    })
  })

  it('POST /api/invitations/{id}/accept still succeeds when switching to the workspace fails', async () => {
    context.setActiveOrganizationForSession.mockRejectedValueOnce(new Error('db hiccup'))
    const handler = await load('~/server/api/invitations/[id]/accept.post')
    state.params = { id: 'inv-1' }
    expect(await handler({})).toMatchObject({ success: true, data: { organization: { id: 'org-9' }, project: null } })
  })

  it('POST /api/invitations/{id}/accept does not switch workspace when the accept is refused', async () => {
    service.acceptOrganizationInvitation.mockRejectedValueOnce(
      Object.assign(new Error('Conflict'), { statusCode: 409, data: { code: 'EMAIL_ALREADY_IN_ORG' } }) as never
    )
    const handler = await load('~/server/api/invitations/[id]/accept.post')
    state.params = { id: 'inv-1' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 409, data: { code: 'EMAIL_ALREADY_IN_ORG' } })
    expect(context.setActiveOrganizationForSession).not.toHaveBeenCalled()
  })
})

describe.each([
  ['POST /api/onboarding/join', '~/server/api/onboarding/join.post', () => service.joinWorkspaceByDomain],
  [
    'POST /api/invitations/{id}/accept',
    '~/server/api/invitations/[id]/accept.post',
    () => service.acceptOrganizationInvitation,
  ],
])('cross-site defence on %s', (_label, path, write) => {
  beforeEach(() => {
    state.principal = { user: { id: 'u1', email: 'jane@acme.com', name: 'Jane' }, session: { id: 's1', userId: 'u1' } }
    state.body = { slug: 'acme' }
    state.params = { id: 'inv-1' }
    write().mockClear()
  })

  it.each([
    ['Sec-Fetch-Site cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site same-site (a workspace subdomain)', { 'sec-fetch-site': 'same-site' }],
    ['a foreign Origin', { origin: 'https://acme.veerify.example' }],
  ])('returns 403 for %s without writing', async (_name, headers) => {
    Object.assign(state.requestHeaders, headers)
    const handler = await load(path)
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403 })
    expect(write()).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    Object.assign(state.requestHeaders, { 'sec-fetch-site': 'same-origin', origin: 'http://req.example' })
    const handler = await load(path)
    await expect(handler({})).resolves.toMatchObject({ success: true })
    expect(write()).toHaveBeenCalled()
  })
})
