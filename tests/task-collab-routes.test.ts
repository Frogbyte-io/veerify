import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
  status: 200,
}))

const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  getTask: vi.fn(),
  createTaskDetailed: vi.fn(),
  updateTask: vi.fn(),
  createEpic: vi.fn(),
  listEpics: vi.fn(),
  getEpic: vi.fn(),
  updateEpic: vi.fn(),
  deleteEpic: vi.fn(),
  listTaskComments: vi.fn(),
  createTaskComment: vi.fn(),
  updateTaskComment: vi.fn(),
  deleteTaskComment: vi.fn(),
  listTaskFeedback: vi.fn(),
  linkTaskFeedback: vi.fn(),
  unlinkTaskFeedback: vi.fn(),
  completeLinkedFeedback: vi.fn(),
  listTaskActivity: vi.fn(),
  listTaskLinks: vi.fn(),
  addTaskLink: vi.fn(),
  removeTaskLink: vi.fn(),
  notifyTaskAssigned: vi.fn(),
  notifyTaskMentioned: vi.fn(),
  publishTasksChanged: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRouterParam: (_event: unknown, name: string) => state.params[name],
}))
vi.mock('~/server/utils/task-access', () => ({ requireTasksAccess: mocks.requireTasksAccess }))
vi.mock('~/server/services/tasks/tasks', () => ({
  getTask: mocks.getTask,
  createTaskDetailed: mocks.createTaskDetailed,
  updateTask: mocks.updateTask,
}))
vi.mock('~/server/services/tasks/epics', () => ({
  createEpic: mocks.createEpic,
  listEpics: mocks.listEpics,
  getEpic: mocks.getEpic,
  updateEpic: mocks.updateEpic,
  deleteEpic: mocks.deleteEpic,
}))
vi.mock('~/server/services/tasks/comments', () => ({
  listTaskComments: mocks.listTaskComments,
  createTaskComment: mocks.createTaskComment,
  updateTaskComment: mocks.updateTaskComment,
  deleteTaskComment: mocks.deleteTaskComment,
}))
vi.mock('~/server/services/tasks/feedback-links', () => ({
  listTaskFeedback: mocks.listTaskFeedback,
  linkTaskFeedback: mocks.linkTaskFeedback,
  unlinkTaskFeedback: mocks.unlinkTaskFeedback,
  completeLinkedFeedback: mocks.completeLinkedFeedback,
}))
vi.mock('~/server/services/tasks/activity', () => ({ listTaskActivity: mocks.listTaskActivity }))
vi.mock('~/server/services/tasks/links', () => ({
  listTaskLinks: mocks.listTaskLinks,
  addTaskLink: mocks.addTaskLink,
  removeTaskLink: mocks.removeTaskLink,
}))
vi.mock('~/server/utils/task-realtime', () => ({
  notifyTaskAssigned: mocks.notifyTaskAssigned,
  notifyTaskMentioned: mocks.notifyTaskMentioned,
  publishTasksChanged: mocks.publishTasksChanged,
}))
vi.mock('~/server/utils/validation', () => ({
  validateBody: vi.fn(async () => state.body),
  validateQuery: vi.fn(() => state.query),
}))

const route = async (path: string) => (await import(`~/server/api/tasks/${path}`)).default as (e: never) => unknown
const event = {} as never

const project = { id: 'p1', organizationId: 'o1', name: 'Veerify', settings: { tasksEnabled: true } }
const session = { user: { id: 'u1', name: 'Mara' } }
const task = { id: 't1', projectId: 'p1', key: 'VEER-1', title: 'Fix' }
const epic = { id: 'e1', key: 'VEER-E2', title: 'Launch' }
const actor = { id: 'u1', name: 'Mara' }

beforeEach(() => {
  vi.clearAllMocks()
  state.params = { projectId: 'p1', taskRef: 'VEER-1', epicRef: 'VEER-E2', commentId: 'c1', feedbackId: 'f1' }
  state.body = {}
  state.query = {}
  state.status = 200
  mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'member', canManage: false })
  mocks.getTask.mockResolvedValue(task)
})

describe('epic routes', () => {
  it('create returns 201 and publishes', async () => {
    state.body = { title: 'Launch' }
    mocks.createEpic.mockResolvedValue(epic)
    const handler = await route('projects/[projectId]/epics/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: epic })
    expect(state.status).toBe(201)
    expect(mocks.createEpic).toHaveBeenCalledWith(project, 'u1', { title: 'Launch' })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('list passes the status filter', async () => {
    state.query = { status: 'open' }
    mocks.listEpics.mockResolvedValue([epic])
    const handler = await route('projects/[projectId]/epics/index.get')
    await expect(handler(event)).resolves.toEqual({ success: true, data: [epic] })
    expect(mocks.listEpics).toHaveBeenCalledWith('p1', { status: 'open' })
  })

  it('get of a missing ref is 404', async () => {
    mocks.getEpic.mockResolvedValue(null)
    const handler = await route('projects/[projectId]/epics/[epicRef].get')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.getEpic).toHaveBeenCalledWith('p1', 'VEER-E2')
  })

  it('patch updates the resolved epic and publishes', async () => {
    state.body = { status: 'closed' }
    mocks.getEpic.mockResolvedValue(epic)
    mocks.updateEpic.mockResolvedValue({ ...epic, status: 'closed' })
    const handler = await route('projects/[projectId]/epics/[epicRef].patch')
    await handler(event)
    expect(mocks.updateEpic).toHaveBeenCalledWith('p1', 'e1', { status: 'closed' })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('delete removes the resolved epic and publishes', async () => {
    mocks.getEpic.mockResolvedValue(epic)
    const handler = await route('projects/[projectId]/epics/[epicRef].delete')
    await expect(handler(event)).resolves.toEqual({ success: true, data: { id: 'e1' } })
    expect(mocks.deleteEpic).toHaveBeenCalledWith('p1', 'e1')
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })
})
