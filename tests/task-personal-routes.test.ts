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
  listAccessibleProjectsForUser: vi.fn(),
  requireScopedProjects: vi.fn(),
  createPersonalTask: vi.fn(),
  createTaskDetailed: vi.fn(),
  getTask: vi.fn(),
  listTasks: vi.fn(),
  updateTask: vi.fn(),
  listTasksAcross: vi.fn(),
  listTaskProjectRefs: vi.fn(),
  createTaskComment: vi.fn(),
  transferToProject: vi.fn(),
  transferToPersonal: vi.fn(),
  transferBetweenProjects: vi.fn(),
  previewProjectMove: vi.fn(),
  publishTasksChanged: vi.fn(),
  notifyTaskMentioned: vi.fn(),
  notifyTaskAssigned: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

// `requireTaskSpace` and `loadSpaceRouteTask` run for real; only what they call is mocked.
vi.mock('~/server/utils/auth-middleware', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('~/server/utils/project-access', () => ({
  requireProjectRole: mocks.requireProjectRole,
  listAccessibleProjectsForUser: mocks.listAccessibleProjectsForUser,
}))
vi.mock('~/server/utils/project-context', () => ({ requireScopedProjects: mocks.requireScopedProjects }))
vi.mock('~/server/services/tasks/tasks', () => ({
  createPersonalTask: mocks.createPersonalTask,
  createTaskDetailed: mocks.createTaskDetailed,
  getTask: mocks.getTask,
  listTasks: mocks.listTasks,
  updateTask: mocks.updateTask,
  listTasksAcross: mocks.listTasksAcross,
  listTaskProjectRefs: mocks.listTaskProjectRefs,
}))
vi.mock('~/server/services/tasks/comments', () => ({ createTaskComment: mocks.createTaskComment }))
vi.mock('~/server/services/tasks/transfer', () => ({
  transferToProject: mocks.transferToProject,
  transferToPersonal: mocks.transferToPersonal,
  transferBetweenProjects: mocks.transferBetweenProjects,
  previewProjectMove: mocks.previewProjectMove,
}))
vi.mock('~/server/utils/task-realtime', () => ({
  publishTasksChanged: mocks.publishTasksChanged,
  notifyTaskMentioned: mocks.notifyTaskMentioned,
  notifyTaskAssigned: mocks.notifyTaskAssigned,
}))
vi.mock('~/server/utils/validation', () => ({
  validateBody: vi.fn(async () => state.body),
  validateQuery: vi.fn(() => state.query),
}))

const route = async (path: string) => (await import(`~/server/api/tasks/${path}`)).default as (e: never) => unknown
const event = { context: { params: state.params } } as never
const syncParams = () => Object.assign((event as { context: { params: object } }).context, { params: state.params })

const session = { user: { id: 'u1', name: 'Mara' }, session: { activeOrganizationId: 'o1' } }
const me = { kind: 'personal', userId: 'u1' }
const project = { id: 'p1', organizationId: 'o1', name: 'Veerify', settings: { tasksEnabled: true } }
const personalTask = { id: 't1', projectId: null, ownerUserId: 'u1', key: 'ME-1', title: 'Mine' }

beforeEach(() => {
  vi.clearAllMocks()
  state.params = { projectId: 'personal', taskRef: 'ME-1' }
  syncParams()
  state.body = {}
  state.query = {}
  state.status = 200
  mocks.requireAuth.mockResolvedValue(session)
  mocks.getTask.mockResolvedValue(personalTask)
})

describe('personal space routes', () => {
  it('create in personal makes a personal task for the caller, 201, on their own channel', async () => {
    state.body = { title: 'Fix the server' }
    mocks.createPersonalTask.mockResolvedValue(personalTask)
    const handler = await route('projects/[projectId]/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: personalTask })
    expect(state.status).toBe(201)
    expect(mocks.createPersonalTask).toHaveBeenCalledWith('u1', { title: 'Fix the server' })
    expect(mocks.createTaskDetailed).not.toHaveBeenCalled()
    expect(mocks.requireProjectRole).not.toHaveBeenCalled()
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith(me)
  })

  it("get looks only in the caller's own personal space", async () => {
    const handler = await route('projects/[projectId]/[taskRef]/index.get')
    await expect(handler(event)).resolves.toEqual({ success: true, data: personalTask })
    expect(mocks.getTask).toHaveBeenCalledWith(me, 'ME-1', 'u1')
  })

  it('a personal PATCH naming a feedback link keeps it for the service to refuse, not silently dropped', async () => {
    const { validateBody } = await import('~/server/utils/validation')
    vi.mocked(validateBody).mockImplementationOnce(async (_event, schema) => schema.parse(state.body))
    state.body = { title: 'Renamed', feedbackId: 'f1' }
    mocks.updateTask.mockRejectedValue(Object.assign(new Error('Bad Request'), { statusCode: 400 }))
    const handler = await route('projects/[projectId]/[taskRef]/index.patch')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.updateTask).toHaveBeenCalledWith(me, 't1', 'u1', { title: 'Renamed', feedbackId: 'f1' })
  })

  it('an unknown personal task is 404', async () => {
    mocks.getTask.mockResolvedValue(null)
    const handler = await route('projects/[projectId]/[taskRef]/comments/index.post')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.createTaskComment).not.toHaveBeenCalled()
  })

  it('a comment on a personal task notifies nobody', async () => {
    state.body = { body: 'note' }
    mocks.createTaskComment.mockResolvedValue({ comment: { id: 'c1', body: 'note' }, mentionedUserIds: ['u2'] })
    const handler = await route('projects/[projectId]/[taskRef]/comments/index.post')
    await handler(event)
    expect(mocks.createTaskComment).toHaveBeenCalledWith(me, 't1', 'u1', { body: 'note' })
    expect(mocks.notifyTaskMentioned).not.toHaveBeenCalled()
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith(me)
  })
})

describe('transfer', () => {
  it('personal → project with Tasks off is 403 and moves nothing', async () => {
    state.body = { to: 'p2' }
    mocks.requireProjectRole.mockResolvedValue({ project: { ...project, id: 'p2', settings: {} }, role: 'member' })
    const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.requireProjectRole).toHaveBeenCalledWith('p2', 'u1', { allowWorkspace: true })
    expect(mocks.transferToProject).not.toHaveBeenCalled()
  })

  it('personal → a project the caller cannot open fails with the access error', async () => {
    state.body = { to: 'p9' }
    mocks.requireProjectRole.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.transferToProject).not.toHaveBeenCalled()
  })

  it('personal → project moves it and publishes on both spaces', async () => {
    state.body = { to: 'p1' }
    mocks.requireProjectRole.mockResolvedValue({ project, role: 'member' })
    mocks.transferToProject.mockResolvedValue({ ...personalTask, projectId: 'p1', key: 'VEER-9' })
    const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
    await expect(handler(event)).resolves.toMatchObject({ data: { key: 'VEER-9' } })
    expect(mocks.transferToProject).toHaveBeenCalledWith('u1', 't1', project, {
      assigneeIds: undefined,
      result: { addedAssigneeIds: [] },
    })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith(me)
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  describe('from a project', () => {
    beforeEach(() => {
      state.params = { projectId: 'p1', taskRef: 'VEER-3' }
      syncParams()
      mocks.requireProjectRole.mockResolvedValue({ project, role: 'admin' })
      mocks.getTask.mockResolvedValue({ id: 't3', projectId: 'p1', key: 'VEER-3' })
    })

    const other = { ...project, id: 'p2', name: 'Ops' }
    const byId = (projects: Record<string, unknown>[]) => async (id: string) => {
      const found = projects.find((item) => item.id === id)
      if (!found) throw Object.assign(new Error('Forbidden'), { statusCode: 403 })
      return { project: found, role: 'member' }
    }

    it('to another project of the workspace moves it and publishes on both projects', async () => {
      state.body = { to: 'p2' }
      mocks.requireProjectRole.mockImplementation(byId([project, other]))
      mocks.transferBetweenProjects.mockResolvedValue({ id: 't3', projectId: 'p2', key: 'OPS-1' })
      const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
      await expect(handler(event)).resolves.toMatchObject({ data: { key: 'OPS-1' } })
      expect(mocks.transferBetweenProjects).toHaveBeenCalledWith('p1', 't3', other, 'u1', {
        expectedPlan: undefined,
        assigneeIds: undefined,
        result: { addedAssigneeIds: [] },
      })
      expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
      expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p2')
    })

    it.each([
      ['another workspace', { ...other, organizationId: 'o2' }, 400],
      ['Tasks off there', { ...other, settings: {} }, 403],
      // Where before whether Tasks is on: a foreign project with Tasks off is still "another workspace".
      ['another workspace with Tasks off', { ...other, organizationId: 'o2', settings: {} }, 400],
      ['its own project', null, 400],
    ])('to a project in %s is refused before the service', async (_label, target, status) => {
      state.body = { to: target ? 'p2' : 'p1' }
      mocks.requireProjectRole.mockImplementation(byId(target ? [project, target] : [project]))
      const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
      await expect(handler(event)).rejects.toMatchObject({ statusCode: status })
      expect(mocks.transferBetweenProjects).not.toHaveBeenCalled()
    })

    it('to a project the caller cannot open fails with the access error', async () => {
      state.body = { to: 'p9' }
      mocks.requireProjectRole.mockImplementation(byId([project]))
      const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
      await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 })
      expect(mocks.transferBetweenProjects).not.toHaveBeenCalled()
    })

    it('the preview checks the target and returns the plan', async () => {
      state.query = { to: 'p2' }
      mocks.requireProjectRole.mockImplementation(byId([project, other]))
      mocks.previewProjectMove.mockResolvedValue({ droppedLabels: ['ui'] })
      const handler = await route('projects/[projectId]/[taskRef]/transfer.get')
      await expect(handler(event)).resolves.toMatchObject({ data: { droppedLabels: ['ui'] } })
      expect(mocks.previewProjectMove).toHaveBeenCalledWith('p1', 't3', other, 'u1')
    })

    it('the preview of a move to personal is 400', async () => {
      state.query = { to: 'personal' }
      const handler = await route('projects/[projectId]/[taskRef]/transfer.get')
      await expect(handler(event)).rejects.toMatchObject({ statusCode: 400 })
      expect(mocks.previewProjectMove).not.toHaveBeenCalled()
    })

    it('to personal passes the caller and canManage, and publishes on both spaces', async () => {
      state.body = { to: 'personal' }
      mocks.transferToPersonal.mockResolvedValue({ id: 't3', projectId: null, key: 'ME-4' })
      const handler = await route('projects/[projectId]/[taskRef]/transfer.post')
      await expect(handler(event)).resolves.toMatchObject({ data: { key: 'ME-4' } })
      expect(mocks.getTask).toHaveBeenCalledWith('p1', 'VEER-3', 'u1')
      expect(mocks.transferToPersonal).toHaveBeenCalledWith('p1', 't3', { id: 'u1', canManage: true })
      expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
      expect(mocks.publishTasksChanged).toHaveBeenCalledWith(me)
    })
  })
})

describe('My tasks and All projects', () => {
  beforeEach(() => {
    mocks.listAccessibleProjectsForUser.mockResolvedValue([
      { id: 'p1', settings: { tasksEnabled: true } },
      { id: 'p2', settings: { tasksEnabled: false } },
      { id: 'p3', settings: { tasksEnabled: true } },
    ])
    mocks.listTasksAcross.mockResolvedValue({ tasks: [personalTask], hasMore: false })
    mocks.listTaskProjectRefs.mockResolvedValue([{ id: 'p1' }, { id: 'p3' }])
  })

  it('mine covers every project with Tasks on plus the caller personal tasks', async () => {
    state.query = { assignee: 'me', limit: 200, offset: 0 }
    const handler = await route('mine.get')
    await expect(handler(event)).resolves.toEqual({
      success: true,
      data: { tasks: [personalTask], projects: [{ id: 'p1' }, { id: 'p3' }], hasMore: false },
    })
    expect(mocks.listTasksAcross).toHaveBeenCalledWith({
      projectIds: ['p1', 'p3'],
      personalOwnerId: 'u1',
      actorUserId: 'u1',
      filters: { assignee: 'me', status: undefined, type: undefined },
      limit: 200,
      offset: 0,
    })
    expect(mocks.listTaskProjectRefs).toHaveBeenCalledWith(['p1', 'p3'])
  })

  it('mine with project=personal only reads personal tasks; one project leaves them out', async () => {
    state.query = { assignee: 'anyone', project: 'personal', limit: 200, offset: 0 }
    const handler = await route('mine.get')
    await handler(event)
    expect(mocks.listTasksAcross).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: [], personalOwnerId: 'u1' })
    )
    state.query = { assignee: 'anyone', project: 'p3', limit: 200, offset: 0 }
    await handler(event)
    expect(mocks.listTasksAcross).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectIds: ['p3'], personalOwnerId: null })
    )
  })

  it('mine with a project the caller cannot use is 403', async () => {
    for (const project of ['p2', 'elsewhere']) {
      state.query = { assignee: 'me', project, limit: 200, offset: 0 }
      const handler = await route('mine.get')
      await expect(handler(event)).rejects.toMatchObject({ statusCode: 403 })
    }
    expect(mocks.listTasksAcross).not.toHaveBeenCalled()
  })

  it('all reads the scope projects with Tasks on and never personal tasks', async () => {
    mocks.requireScopedProjects.mockResolvedValue({ session, projects: [{ id: 'p1' }, { id: 'p3' }] })
    state.query = { board: '1', assignee: 'me', limit: 50, offset: 0 }
    const handler = await route('all.get')
    await handler(event)
    expect(mocks.requireScopedProjects).toHaveBeenCalledWith(event, { module: 'tasksEnabled' })
    expect(mocks.listTasksAcross).toHaveBeenCalledWith({
      projectIds: ['p1', 'p3'],
      personalOwnerId: null,
      actorUserId: 'u1',
      filters: { status: undefined, type: undefined, priority: undefined, assignee: 'me', board: true },
      limit: 50,
      offset: 0,
    })
  })
})
