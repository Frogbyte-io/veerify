import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
}))

const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  listAreas: vi.fn(),
  createArea: vi.fn(),
  addDefaultAreas: vi.fn(),
  updateArea: vi.fn(),
  deleteArea: vi.fn(),
  getEpic: vi.fn(),
  projectMap: vi.fn(),
  epicMap: vi.fn(),
  publishTasksChanged: vi.fn(),
  setResponseStatus: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', mocks.setResponseStatus)
vi.stubGlobal('getQuery', () => ({ counts: '1' }))
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.mock('~/server/utils/task-access', () => ({ requireTasksAccess: mocks.requireTasksAccess }))
vi.mock('~/server/services/tasks/areas', () => ({
  listAreas: mocks.listAreas,
  createArea: mocks.createArea,
  addDefaultAreas: mocks.addDefaultAreas,
  updateArea: mocks.updateArea,
  deleteArea: mocks.deleteArea,
}))
vi.mock('~/server/services/tasks/epics', () => ({ getEpic: mocks.getEpic }))
vi.mock('~/server/services/tasks/map', () => ({ projectMap: mocks.projectMap, epicMap: mocks.epicMap }))
vi.mock('~/server/utils/task-realtime', () => ({ publishTasksChanged: mocks.publishTasksChanged }))
vi.mock('~/server/utils/validation', () => ({ validateBody: vi.fn(async () => state.body) }))

const route = async (path: string) => (await import(`~/server/api/tasks/${path}`)).default as (e: never) => unknown
const event = {} as never

const project = { id: 'p1', organizationId: 'o1', name: 'Acme', settings: { tasksEnabled: true } }
const session = { user: { id: 'u1', name: 'Alex' } }

beforeEach(() => {
  vi.clearAllMocks()
  state.params = { projectId: 'p1', areaId: 'a1', epicRef: 'ACME-E1' }
  state.body = {}
  mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'admin', canManage: true })
})

describe('area routes', () => {
  it('lists for members (no admin check)', async () => {
    mocks.listAreas.mockResolvedValue([{ id: 'a1' }])
    await expect((await route('projects/[projectId]/areas/index.get'))(event)).resolves.toEqual({
      success: true,
      data: [{ id: 'a1' }],
    })
    expect(mocks.requireTasksAccess).toHaveBeenCalledWith(event)
    expect(mocks.listAreas).toHaveBeenCalledWith('p1', { counts: true })
  })

  it('writes need project admins and publish the change', async () => {
    state.body = { name: 'Hardware' }
    mocks.createArea.mockResolvedValue({ id: 'a1' })
    await (
      await route('projects/[projectId]/areas/index.post')
    )(event)
    expect(mocks.requireTasksAccess).toHaveBeenLastCalledWith(event, { admin: true })
    expect(mocks.createArea).toHaveBeenCalledWith('p1', 'u1', { name: 'Hardware' })
    expect(mocks.setResponseStatus).toHaveBeenCalledWith(event, 201)

    mocks.addDefaultAreas.mockResolvedValue([])
    await (
      await route('projects/[projectId]/areas/defaults.post')
    )(event)
    expect(mocks.requireTasksAccess).toHaveBeenLastCalledWith(event, { admin: true })
    expect(mocks.addDefaultAreas).toHaveBeenCalledWith('p1', 'u1')

    state.body = { position: 1 }
    await (
      await route('projects/[projectId]/areas/[areaId].patch')
    )(event)
    expect(mocks.updateArea).toHaveBeenCalledWith('p1', 'a1', { position: 1 })

    mocks.deleteArea.mockResolvedValue({ epics: 1, tasks: 2 })
    await expect((await route('projects/[projectId]/areas/[areaId].delete'))(event)).resolves.toEqual({
      success: true,
      data: { epics: 1, tasks: 2 },
    })
    expect(mocks.requireTasksAccess).toHaveBeenLastCalledWith(event, { admin: true })
    expect(mocks.publishTasksChanged).toHaveBeenCalledTimes(4)
  })

  it('a refused admin check stops the write', async () => {
    mocks.requireTasksAccess.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    await expect((await route('projects/[projectId]/areas/index.post'))(event)).rejects.toMatchObject({
      statusCode: 403,
    })
    expect(mocks.createArea).not.toHaveBeenCalled()
  })
})

describe('map routes', () => {
  it('reads the project map', async () => {
    mocks.projectMap.mockResolvedValue({ areas: [], epics: [], edges: [], loose: [] })
    await expect((await route('projects/[projectId]/map.get'))(event)).resolves.toMatchObject({ success: true })
    expect(mocks.projectMap).toHaveBeenCalledWith('p1')
  })

  it('reads an epic map for the caller, 404 for an unknown epic', async () => {
    const epic = { id: 'e1', children: [] }
    mocks.getEpic.mockResolvedValue(epic)
    mocks.epicMap.mockResolvedValue({ epic })
    await (
      await route('projects/[projectId]/epics/[epicRef]/map.get')
    )(event)
    expect(mocks.getEpic).toHaveBeenCalledWith('p1', 'ACME-E1')
    expect(mocks.epicMap).toHaveBeenCalledWith('p1', epic, 'u1')

    mocks.getEpic.mockResolvedValue(null)
    await expect((await route('projects/[projectId]/epics/[epicRef]/map.get'))(event)).rejects.toMatchObject({
      statusCode: 404,
    })
  })
})
