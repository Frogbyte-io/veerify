import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ body: {} as Record<string, unknown> }))
const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireProjectRole: vi.fn(),
  requireTasksWorkspace: vi.fn(),
  requireRateLimit: vi.fn(),
  suggestTaskTitle: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/project-access', () => ({ requireProjectRole: mocks.requireProjectRole }))
vi.mock('~/server/utils/task-workspace', () => ({ requireTasksWorkspace: mocks.requireTasksWorkspace }))
vi.mock('~/server/utils/rate-limit', () => ({ requireRateLimit: mocks.requireRateLimit }))
vi.mock('~/server/services/tasks/title-suggestion', () => ({ suggestTaskTitle: mocks.suggestTaskTitle }))
vi.mock('~/server/utils/validation', () => ({ validateBody: vi.fn(async () => state.body) }))

const handler = async () =>
  (await import('~/server/api/tasks/title-suggestion.post')).default as unknown as (e: unknown) => Promise<unknown>
const session = { user: { id: 'u1' } }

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
  state.body = { description: 'Do the thing. Soon.' }
  mocks.requireAuth.mockResolvedValue(session)
  mocks.requireRateLimit.mockResolvedValue(undefined)
  mocks.requireTasksWorkspace.mockResolvedValue({ session, organizationId: 'o1' })
  mocks.requireProjectRole.mockResolvedValue({
    project: { id: 'p1', organizationId: 'o2', settings: { tasksEnabled: true } },
    role: 'member',
  })
  mocks.suggestTaskTitle.mockResolvedValue({ title: 'Do the thing', source: 'ai' })
})

describe('POST /api/tasks/title-suggestion', () => {
  it("uses the project's workspace after checking project access", async () => {
    state.body = { description: 'Do the thing.', projectId: 'p1' }
    const result = await (await handler())({})
    expect(mocks.requireProjectRole).toHaveBeenCalledWith('p1', 'u1', { allowWorkspace: true })
    expect(mocks.suggestTaskTitle).toHaveBeenCalledWith(
      'o2',
      'Do the thing.',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(result).toMatchObject({ data: { title: 'Do the thing', source: 'ai' } })
  })

  it('refuses a project with Tasks off, and passes on a project access refusal', async () => {
    state.body = { description: 'x', projectId: 'p1' }
    mocks.requireProjectRole.mockResolvedValueOnce({
      project: { id: 'p1', organizationId: 'o2', settings: { tasksEnabled: false } },
      role: 'member',
    })
    expect(await statusOf((await handler())({}))).toBe(403)
    mocks.requireProjectRole.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    expect(await statusOf((await handler())({}))).toBe(403)
    expect(mocks.suggestTaskTitle).not.toHaveBeenCalled()
  })

  it('personal and No project use the workspace the page names', async () => {
    state.body = { description: 'x', projectId: 'personal', organizationId: 'o3' }
    await (
      await handler()
    )({})
    expect(mocks.requireTasksWorkspace).toHaveBeenCalledWith({}, 'o3')
    expect(mocks.requireProjectRole).not.toHaveBeenCalled()
    expect(mocks.suggestTaskTitle).toHaveBeenCalledWith('o1', 'x', expect.anything())
  })

  it('is rate limited per user', async () => {
    mocks.requireRateLimit.mockRejectedValueOnce(Object.assign(new Error('Too Many Requests'), { statusCode: 429 }))
    expect(await statusOf((await handler())({}))).toBe(429)
    expect(mocks.requireRateLimit).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ identifier: 'task-title-suggestion', subject: 'u1', maxRequests: 20 })
    )
    expect(mocks.suggestTaskTitle).not.toHaveBeenCalled()
  })

  it('needs a signed-in caller', async () => {
    mocks.requireAuth.mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))
    expect(await statusOf((await handler())({}))).toBe(401)
  })
})
