import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ query: {} as Record<string, unknown> }))
const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  requireGithubApp: vi.fn(),
  listPickerIssues: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getQuery', () => state.query)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

vi.mock('~/server/utils/task-access', () => ({ requireTasksAccess: mocks.requireTasksAccess }))
vi.mock('~/server/services/github/config', () => ({ requireGithubApp: mocks.requireGithubApp }))
vi.mock('~/server/services/github/picker', () => ({ listPickerIssues: mocks.listPickerIssues }))

const { default: handler } = await import('~/server/api/tasks/projects/[projectId]/github/issues.get')

const call = (query: Record<string, unknown>) => {
  state.query = query
  return (handler as (event: unknown) => Promise<unknown>)({})
}

describe('GET /api/tasks/projects/[projectId]/github/issues', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireTasksAccess.mockResolvedValue({ session: { user: { id: 'u1' } }, project: { id: 'p1' } })
    mocks.requireGithubApp.mockReturnValue({})
    mocks.listPickerIssues.mockResolvedValue({ issues: [], page: 1, hasMore: false })
  })

  it("refuses a search page past GitHub's 1,000 results (20 pages of 50) without asking GitHub", async () => {
    await expect(call({ connectionId: 'c1', q: 'login', page: '21' })).rejects.toMatchObject({
      statusCode: 400,
      data: { error: { code: 'VALIDATION_ERROR' } },
    })
    expect(mocks.listPickerIssues).not.toHaveBeenCalled()
  })

  it('serves search page 20, and pages past 20 when there is no search text', async () => {
    await call({ connectionId: 'c1', q: 'login', page: '20' })
    await call({ connectionId: 'c1', q: '   ', page: '21' })
    expect(mocks.listPickerIssues).toHaveBeenCalledTimes(2)
    expect(mocks.listPickerIssues.mock.calls[1]![1]).toMatchObject({ page: 21 })
  })
})
