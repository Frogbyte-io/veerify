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

// `requireTaskViewTarget` runs for real; only what it calls is mocked.
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/project-access', () => ({ requireProjectRole: mocks.requireProjectRole }))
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
  mocks.requireAuthWithOrganization.mockResolvedValue({ session, organizationId: 'o1', organizationRole: 'member' })
})

describe('task view routes', () => {
  it('lists a project tab set after checking project access', async () => {
    state.query = { scope: 'project', projectId: 'p1' }
    mocks.listTaskViews.mockResolvedValue([view])
    const result = await (await route('index.get'))(event)
    expect(mocks.requireProjectRole).toHaveBeenCalledWith('p1', 'u1', { allowWorkspace: true })
    expect(mocks.listTaskViews).toHaveBeenCalledWith('u1', { project })
    expect(result).toMatchObject({ data: [view] })
  })

  it('refuses a project with Tasks off before reading views', async () => {
    state.query = { scope: 'project', projectId: 'p1' }
    mocks.requireProjectRole.mockResolvedValue({ project: { ...project, settings: { tasksEnabled: false } } })
    expect((await rejection((await route('index.get'))(event))).statusCode).toBe(403)
    expect(mocks.listTaskViews).not.toHaveBeenCalled()
  })

  it('passes on a project the caller cannot open', async () => {
    state.body = { scope: 'project', projectId: 'p9', name: 'x', visibility: 'private', config: {} }
    mocks.requireProjectRole.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    expect((await rejection((await route('index.post'))(event))).statusCode).toBe(403)
    expect(mocks.createTaskView).not.toHaveBeenCalled()
  })

  it('lists My tasks views of the active workspace', async () => {
    state.query = { scope: 'mine' }
    mocks.listTaskViews.mockResolvedValue([])
    await (
      await route('index.get')
    )(event)
    expect(mocks.requireProjectRole).not.toHaveBeenCalled()
    expect(mocks.listTaskViews).toHaveBeenCalledWith('u1', { organizationId: 'o1', scope: 'mine' })
  })

  it('creates a view with 201', async () => {
    state.body = { scope: 'all', name: 'Urgent', visibility: 'workspace', config: { filters: { priority: 'urgent' } } }
    mocks.createTaskView.mockResolvedValue(view)
    const result = await (await route('index.post'))(event)
    expect(state.status).toBe(201)
    expect(mocks.createTaskView).toHaveBeenCalledWith(
      'u1',
      { organizationId: 'o1', scope: 'all' },
      { name: 'Urgent', visibility: 'workspace', config: { filters: { priority: 'urgent' } } }
    )
    expect(result).toMatchObject({ data: view })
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
