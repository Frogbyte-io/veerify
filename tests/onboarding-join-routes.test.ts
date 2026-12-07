import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Joining a workspace by email domain is for browser sessions only: a personal API key (`vfy_usr_...`) gets 403 from
 * `requireInteractiveSession`. The rules themselves are covered by `tests/integration/organization-signup-domains.test.ts`.
 */

const state = vi.hoisted(() => ({
  principal: null as unknown,
  body: {} as unknown,
}))

const service = vi.hoisted(() => ({
  findJoinableWorkspace: vi.fn(async () => ({
    id: 'org-9',
    slug: 'acme',
    name: 'Acme',
    logo: null,
    memberCount: 3,
    requiresVerification: false,
  })),
  joinWorkspaceByDomain: vi.fn(async () => ({
    organization: { id: 'org-9', slug: 'acme', name: 'Acme' },
    memberId: 'm-1',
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
  state.body = {}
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
})
