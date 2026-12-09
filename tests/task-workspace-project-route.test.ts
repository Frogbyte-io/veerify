import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ raw: '' }))
const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireAuthWithOrganization: vi.fn(),
  requireOrganizationMember: vi.fn(),
  ensureWorkspaceProject: vi.fn(),
  workspaceProjectDto: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.mock('~/server/utils/json-body-limit', () => ({
  readRawBodyWithLimit: async () => Buffer.from(state.raw, 'utf8'),
}))
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/project-context', () => ({ requireAuthWithOrganization: mocks.requireAuthWithOrganization }))
vi.mock('~/server/utils/project-access', () => ({ requireOrganizationMember: mocks.requireOrganizationMember }))
vi.mock('~/server/services/tasks/workspace-project', () => ({
  ensureWorkspaceProject: mocks.ensureWorkspaceProject,
  workspaceProjectDto: mocks.workspaceProjectDto,
}))

const handler = async () =>
  (await import('~/server/api/tasks/workspace-project.post')).default as unknown as (event: unknown) => Promise<unknown>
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
  state.raw = ''
  mocks.requireAuth.mockResolvedValue(session)
  mocks.requireAuthWithOrganization.mockResolvedValue({ session, organizationId: 'o1' })
  mocks.ensureWorkspaceProject.mockResolvedValue({ id: 'ws' })
  mocks.workspaceProjectDto.mockResolvedValue({ id: 'ws' })
})

describe('POST /api/tasks/workspace-project', () => {
  it('uses the active workspace without a body', async () => {
    expect(await statusOf((await handler())({}))).toBe(200)
    expect(mocks.ensureWorkspaceProject).toHaveBeenCalledWith('o1', 'u1')
  })

  it('answers 400 for a body that does not parse, never falling back to the active workspace', async () => {
    for (const raw of ['{nope', 'undefined', 'NULL', 'null', '42', '"o2"']) {
      state.raw = raw
      expect(await statusOf((await handler())({}))).toBe(400)
    }
    expect(mocks.requireAuth).toHaveBeenCalled()
    expect(mocks.ensureWorkspaceProject).not.toHaveBeenCalled()
  })

  it('answers 400 for a body that is not an object', async () => {
    state.raw = '["o2"]'
    expect(await statusOf((await handler())({}))).toBe(400)
    expect(mocks.ensureWorkspaceProject).not.toHaveBeenCalled()
  })

  it('checks membership of a named workspace', async () => {
    state.raw = JSON.stringify({ organizationId: 'o2' })
    expect(await statusOf((await handler())({}))).toBe(200)
    expect(mocks.requireOrganizationMember).toHaveBeenCalledWith('o2', 'u1')
    expect(mocks.ensureWorkspaceProject).toHaveBeenCalledWith('o2', 'u1')
  })
})
