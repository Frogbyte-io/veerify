import { beforeEach, describe, expect, it, vi } from 'vitest'
import { critterSvg } from '../lib/critter-avatar'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: undefined as unknown,
  responseHeaders: {} as Record<string, string>,
}))
const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireRateLimit: vi.fn(),
  setUserCritterAvatar: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_e: unknown, name: string) => state.params[name])
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('setResponseHeaders', (_e: unknown, headers: Record<string, string>) => (state.responseHeaders = headers))
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: mocks.requireRateLimit, rateLimits: { standard: {} } }))
vi.mock('~/server/services/user-avatar', () => ({ setUserCritterAvatar: mocks.setUserCritterAvatar }))

const { default: imageHandler } = await import('../server/api/avatars/critter/[finish]/[file].get')
const { default: setHandler } = await import('../server/api/user/avatar/critter.put')

describe('GET /api/avatars/critter/:finish/:seed.svg', () => {
  beforeEach(() => {
    state.responseHeaders = {}
  })

  it('serves the critter as a locked-down, cacheable SVG', () => {
    state.params = { finish: 'clay', file: 'k3x9q2.svg' }
    expect((imageHandler as (e: unknown) => string)({})).toBe(critterSvg('k3x9q2', 'clay'))
    expect(state.responseHeaders).toMatchObject({
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    })
    expect(state.responseHeaders['content-security-policy']).toContain("default-src 'none'")
  })

  it.each([
    { finish: 'gold', file: 'k3x9q2.svg' },
    { finish: 'flat', file: 'k3x9q2.png' },
    { finish: 'flat', file: 'K3X9Q2.svg' },
    { finish: 'flat', file: 'abc.svg' },
    { finish: 'flat', file: '../x.svg' },
  ])('404s for $finish/$file', (params) => {
    state.params = params
    expect(() => (imageHandler as (e: unknown) => string)({})).toThrow(expect.objectContaining({ statusCode: 404 }))
  })
})

describe('PUT /api/user/avatar/critter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAuth.mockResolvedValue({ user: { id: 'u1' } })
    mocks.setUserCritterAvatar.mockResolvedValue({ id: 'u1', image: '/api/avatars/critter/vinyl/k3x9q2.svg' })
  })

  it('saves the critter for the caller', async () => {
    state.body = { seed: 'k3x9q2', finish: 'vinyl' }
    const response = await (setHandler as (e: unknown) => Promise<{ data: unknown }>)({})
    expect(mocks.requireAuth).toHaveBeenCalled()
    expect(mocks.requireRateLimit).toHaveBeenCalled()
    expect(mocks.setUserCritterAvatar).toHaveBeenCalledWith('u1', 'k3x9q2', 'vinyl')
    expect(response.data).toEqual({ user: { id: 'u1', image: '/api/avatars/critter/vinyl/k3x9q2.svg' } })
  })

  it('refuses a caller who is not signed in', async () => {
    mocks.requireAuth.mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
    state.body = { seed: 'k3x9q2' }
    await expect((setHandler as (e: unknown) => Promise<unknown>)({})).rejects.toMatchObject({ statusCode: 401 })
    expect(mocks.setUserCritterAvatar).not.toHaveBeenCalled()
  })

  it('stops at the rate limit', async () => {
    mocks.requireRateLimit.mockRejectedValueOnce(Object.assign(new Error('Too many'), { statusCode: 429 }))
    state.body = { seed: 'k3x9q2' }
    await expect((setHandler as (e: unknown) => Promise<unknown>)({})).rejects.toMatchObject({ statusCode: 429 })
    expect(mocks.setUserCritterAvatar).not.toHaveBeenCalled()
  })

  it('defaults to the flat finish', async () => {
    state.body = { seed: 'k3x9q2' }
    await (setHandler as (e: unknown) => Promise<unknown>)({})
    expect(mocks.setUserCritterAvatar).toHaveBeenCalledWith('u1', 'k3x9q2', 'flat')
  })

  it.each([{ seed: 'no' }, { seed: 'Upper1' }, { seed: 'k3x9q2', finish: 'gold' }, {}])('refuses %o', async (body) => {
    state.body = body
    await expect((setHandler as (e: unknown) => Promise<unknown>)({})).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.setUserCritterAvatar).not.toHaveBeenCalled()
  })
})
