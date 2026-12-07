import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The signup-domain routes act for whoever `requireAuth` resolves: a browser session or a personal API key
 * (`vfy_usr_...`) behave the same and reach the shared service with the user id. The rules themselves are covered by
 * `organization-signup-domain-rules.test.ts` and `tests/integration/organization-signup-domains.test.ts`.
 */

const state = vi.hoisted(() => ({
  principal: null as unknown,
  body: {} as unknown,
  params: {} as Record<string, string>,
  status: null as number | null,
}))

const service = vi.hoisted(() => ({
  listSignupDomains: vi.fn(async () => ({ domains: [], notifyAdmins: true })),
  addSignupDomain: vi.fn(async () => ({ id: 'd-1', domain: 'frogbyte.io', createdAt: new Date(0), createdBy: null })),
  removeSignupDomain: vi.fn(async () => ({ id: 'd-1' })),
  setSignupDomainNotifyAdmins: vi.fn(async () => ({ notifyAdmins: false })),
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
vi.mock('~/server/services/organization-signup-domains', () => service)

const user = { id: 'u1', email: 'owner@frogbyte.io', name: 'Owner' }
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
])('signup domain routes with a %s', (_label, principal) => {
  beforeEach(() => {
    state.principal = principal
  })

  it('GET /api/orgs/{slug}/signup-domains lists as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains.get')
    const result = await handler({})
    expect(result).toEqual({ success: true, data: { domains: [], notifyAdmins: true } })
    expect(service.listSignupDomains).toHaveBeenCalledWith({ organizationId: 'org-1', actorId: 'u1' })
  })

  it('POST /api/orgs/{slug}/signup-domains claims as the caller with 201', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains.post')
    state.body = { domain: 'frogbyte.io' }
    const result = await handler({})
    expect(state.status).toBe(201)
    expect(result.success).toBe(true)
    expect(service.addSignupDomain).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actor: { id: 'u1' },
      domain: 'frogbyte.io',
    })
  })

  it('DELETE /api/orgs/{slug}/signup-domains/{domainId} removes as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains/[domainId].delete')
    state.params.domainId = 'd-1'
    const result = await handler({})
    expect(result).toEqual({ success: true, data: { id: 'd-1' } })
    expect(service.removeSignupDomain).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actorId: 'u1',
      domainId: 'd-1',
    })
  })

  it('PUT /api/orgs/{slug}/signup-domains/settings sets notifyAdmins as the caller', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains/settings.put')
    state.body = { notifyAdmins: false }
    const result = await handler({})
    expect(result).toEqual({ success: true, data: { notifyAdmins: false } })
    expect(service.setSignupDomainNotifyAdmins).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actorId: 'u1',
      notifyAdmins: false,
    })
  })
})

describe('validation', () => {
  beforeEach(() => {
    state.principal = keyPrincipal
  })

  it('rejects a non-boolean notifyAdmins with 400', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains/settings.put')
    state.body = { notifyAdmins: 'yes' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(service.setSignupDomainNotifyAdmins).not.toHaveBeenCalled()
  })

  it('leaves domain validation to the service, which answers INVALID_DOMAIN', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains.post')
    service.addSignupDomain.mockRejectedValueOnce(
      Object.assign(new Error('Enter a domain such as example.com.'), {
        statusCode: 400,
        data: { code: 'INVALID_DOMAIN' },
      })
    )
    state.body = { domain: '   ' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400, data: { code: 'INVALID_DOMAIN' } })
    expect(service.addSignupDomain).toHaveBeenCalledWith({
      organizationId: 'org-1',
      actor: { id: 'u1' },
      domain: '   ',
    })
  })

  it('rejects a missing domain with 400', async () => {
    const handler = await load('~/server/api/orgs/[slug]/signup-domains.post')
    state.body = {}
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    expect(service.addSignupDomain).not.toHaveBeenCalled()
  })
})
