import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  query: {} as Record<string, unknown>,
  params: {} as Record<string, string>,
  status: 200,
  responseHeaders: {} as Record<string, unknown>,
}))
const mocks = vi.hoisted(() => ({
  loadSpaceRouteTask: vi.fn(),
  requireAuth: vi.fn(),
  requireRateLimit: vi.fn(),
  readRawBodyWithLimit: vi.fn(),
  storeTaskImage: vi.fn(),
  readableTaskImage: vi.fn(),
  getObject: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getHeader', (_e: unknown, name: string) => state.headers[name])
vi.stubGlobal('getQuery', () => state.query)
vi.stubGlobal('getRouterParam', (_e: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_e: unknown, status: number) => (state.status = status))
vi.stubGlobal(
  'setResponseHeaders',
  (_e: unknown, headers: Record<string, unknown>) => (state.responseHeaders = headers)
)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('~/server/utils/task-route', () => ({ loadSpaceRouteTask: mocks.loadSpaceRouteTask }))
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: mocks.requireRateLimit }))
vi.mock('~/server/utils/json-body-limit', () => ({ readRawBodyWithLimit: mocks.readRawBodyWithLimit }))
vi.mock('~/server/utils/storage', () => ({ getStorageProvider: () => ({ getObject: mocks.getObject }) }))
vi.mock('~/server/utils/feedback-attachments', () => ({ isMissingStorageObject: () => false }))
vi.mock('~/server/services/tasks/images', async () => {
  const actual = await vi.importActual<typeof import('~/server/services/tasks/images')>(
    '~/server/services/tasks/images'
  )
  return {
    TASK_IMAGE_UPLOADS_PER_MINUTE: actual.TASK_IMAGE_UPLOADS_PER_MINUTE,
    requireTaskImageType: actual.requireTaskImageType,
    storeTaskImage: mocks.storeTaskImage,
    readableTaskImage: mocks.readableTaskImage,
  }
})

const upload = async () =>
  (await import('~/server/api/tasks/projects/[projectId]/[taskRef]/images.post')).default as unknown as (
    e: unknown
  ) => Promise<any>
const read = async () =>
  (await import('~/server/api/tasks/images/[imageId].get')).default as unknown as (e: unknown) => Promise<any>

async function statusOf(promise: Promise<unknown>) {
  try {
    await promise
    return 200
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.headers = { 'content-type': 'image/png' }
  state.query = { name: 'shot.png' }
  state.params = {}
  state.status = 200
  mocks.loadSpaceRouteTask.mockResolvedValue({ session: { user: { id: 'u1' } }, task: { id: 't1' } })
  mocks.requireAuth.mockResolvedValue({ user: { id: 'u1' } })
  mocks.readRawBodyWithLimit.mockResolvedValue(Buffer.from('png-bytes'))
  mocks.storeTaskImage.mockResolvedValue({ id: 'img-00000001', url: '/api/tasks/images/img-00000001' })
})

describe('POST …/images', () => {
  it('stores the body for the task the route authorized, with 201', async () => {
    const result = await (await upload())({})
    expect(state.status).toBe(201)
    expect(mocks.storeTaskImage).toHaveBeenCalledWith({
      taskId: 't1',
      userId: 'u1',
      buffer: Buffer.from('png-bytes'),
      fileName: 'shot.png',
      declaredType: 'image/png',
    })
    expect(mocks.readRawBodyWithLimit).toHaveBeenCalledWith({}, 10 * 1024 * 1024)
    expect(result.data.id).toBe('img-00000001')
  })

  it('refuses other types before reading the body', async () => {
    state.headers = { 'content-type': 'image/svg+xml' }
    expect(await statusOf((await upload())({}))).toBe(400)
    expect(mocks.readRawBodyWithLimit).not.toHaveBeenCalled()
  })

  it('passes on access refusals, size limits and the rate limit', async () => {
    mocks.loadSpaceRouteTask.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { statusCode: 404 }))
    expect(await statusOf((await upload())({}))).toBe(404)
    mocks.readRawBodyWithLimit.mockRejectedValueOnce(Object.assign(new Error('Too Large'), { statusCode: 413 }))
    expect(await statusOf((await upload())({}))).toBe(413)
    mocks.requireRateLimit.mockRejectedValueOnce(Object.assign(new Error('Too Many'), { statusCode: 429 }))
    expect(await statusOf((await upload())({}))).toBe(429)
    expect(mocks.requireRateLimit).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ identifier: 'task-image-upload', subject: 'u1' })
    )
    expect(mocks.storeTaskImage).not.toHaveBeenCalled()
  })
})

describe('GET /api/tasks/images/:id', () => {
  it('serves a readable image with private, sandboxed headers', async () => {
    state.params = { imageId: 'img-00000001' }
    mocks.readableTaskImage.mockResolvedValue({
      storageKey: 'task-images/t1/img.png',
      contentType: 'image/png',
      fileName: 'a b.png',
    })
    mocks.getObject.mockResolvedValue(Buffer.from('bytes'))
    const body = await (await read())({})
    expect(mocks.readableTaskImage).toHaveBeenCalledWith('img-00000001', 'u1')
    expect(body).toEqual(Buffer.from('bytes'))
    expect(state.responseHeaders).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'content-disposition': 'inline; filename="a_b.png"',
    })
  })

  it('answers 404 for an image the caller cannot see, or a malformed id', async () => {
    state.params = { imageId: 'img-00000001' }
    mocks.readableTaskImage.mockResolvedValue(null)
    expect(await statusOf((await read())({}))).toBe(404)
    state.params = { imageId: '../secret' }
    expect(await statusOf((await read())({}))).toBe(404)
    expect(mocks.getObject).not.toHaveBeenCalled()
  })
})
