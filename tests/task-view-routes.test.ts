import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
  status: 200,
}))

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireProjectRole: vi.fn(),
  requireOrganizationMember: vi.fn(),
  requireAuthWithOrganization: vi.fn(),
  listTaskViews: vi.fn(),
  createTaskView: vi.fn(),
  getTaskView: vi.fn(),
  updateTaskView: vi.fn(),
  deleteTaskView: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/project-access', () => ({
  requireProjectRole: mocks.requireProjectRole,
  requireOrganizationMember: mocks.requireOrganizationMember,
}))
vi.mock('~/server/utils/project-context', () => ({ requireAuthWithOrganization: mocks.requireAuthWithOrganization }))
vi.mock('~/server/services/tasks/views', () => ({
  listTaskViews: mocks.listTaskViews,
  createTaskView: mocks.createTaskView,
  getTaskView: mocks.getTaskView,
  updateTaskView: mocks.updateTaskView,
  deleteTaskView: mocks.deleteTaskView,
}))
vi.mock('~/server/utils/validation', () => ({
  validateBody: vi.fn(async () => state.body),
  validateQuery: vi.fn(() => state.query),
}))

const route = async (path: string) =>
  (await import(`~/server/api/tasks/views/${path}.ts`)).default as (e: never) => unknown
const event = { context: {} } as never

const session = { user: { id: 'u1' }, session: { activeOrganizationId: 'o1' } }
const project = { id: 'p1', organizationId: 'o1', settings: { tasksEnabled: true } }
const view = { id: 'v1', name: 'Bugs', canEdit: true }

async function rejection(promise: unknown) {
  try {
    await promise
  } catch (err) {
    return err as { statusCode: number }
  }
  throw new Error('expected a rejection')
}

beforeEach(() => {
  vi.clearAllMocks()
  state.params = {}
  state.body = {}
  state.query = {}
  state.status = 200
  mocks.requireAuth.mockResolvedValue(session)
  mocks.requireProjectRole.mockResolvedValue({ project, role: 'member' })
  mocks.requireOrganizationMember.mockResolvedValue({ role: 'member' })
  mocks.requireAuthWithOrganization.mockResolvedValue({ session, organizationId: 'o1', organizationRole: 'member' })
})

describe('task view routes', () => {
  it('lists the active workspace views', async () => {
    mocks.listTaskViews.mockResolvedValue([view])
    const result = await (await route('index.get'))(event)
    expect(mocks.requireAuthWithOrganization).toHaveBeenCalled()
    expect(mocks.listTaskViews).toHaveBeenCalledWith('u1', 'o1')
    expect(result).toMatchObject({ data: [view] })
  })

  it('creates a view in the active workspace with 201', async () => {
    state.body = { name: 'Urgent', visibility: 'workspace', config: { filters: { priority: 'urgent' } } }
    mocks.createTaskView.mockResolvedValue(view)
    const result = await (await route('index.post'))(event)
    expect(state.status).toBe(201)
    expect(mocks.createTaskView).toHaveBeenCalledWith('u1', 'o1', {
      name: 'Urgent',
      visibility: 'workspace',
      config: { filters: { priority: 'urgent' } },
    })
    expect(result).toMatchObject({ data: view })
  })

  it('creates a view in the workspace the page names, after checking membership there', async () => {
    state.body = { organizationId: 'o2', name: 'Theirs', visibility: 'private', config: {} }
    mocks.createTaskView.mockResolvedValue(view)
    await (
      await route('index.post')
    )(event)
    expect(mocks.requireAuthWithOrganization).not.toHaveBeenCalled()
    expect(mocks.requireOrganizationMember).toHaveBeenCalledWith('o2', 'u1')
    expect(mocks.createTaskView).toHaveBeenCalledWith('u1', 'o2', { name: 'Theirs', visibility: 'private', config: {} })
  })

  it('refuses a named workspace the caller is not a member of', async () => {
    state.body = { organizationId: 'o9', name: 'Nope', visibility: 'private', config: {} }
    mocks.requireOrganizationMember.mockRejectedValue(
      Object.assign(new Error('Forbidden'), { statusCode: 403, statusMessage: 'Forbidden' })
    )
    expect((await rejection((await route('index.post'))(event))).statusCode).toBe(403)
    expect(mocks.createTaskView).not.toHaveBeenCalled()
  })

  it('answers 404 for a view the caller cannot see', async () => {
    state.params = { viewId: 'v9' }
    mocks.getTaskView.mockResolvedValue(null)
    expect((await rejection((await route('[viewId].get'))(event))).statusCode).toBe(404)
    expect(mocks.getTaskView).toHaveBeenCalledWith('u1', 'v9')
  })

  it('patches and deletes as the caller', async () => {
    state.params = { viewId: 'v1' }
    state.body = { name: 'Renamed' }
    mocks.updateTaskView.mockResolvedValue({ ...view, name: 'Renamed' })
    await (
      await route('[viewId].patch')
    )(event)
    expect(mocks.updateTaskView).toHaveBeenCalledWith('u1', 'v1', { name: 'Renamed' })
    const deleted = await (await route('[viewId].delete'))(event)
    expect(mocks.deleteTaskView).toHaveBeenCalledWith('u1', 'v1')
    expect(deleted).toMatchObject({ data: { id: 'v1' } })
  })
})
