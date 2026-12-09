import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
  status: 200,
  access: null as unknown,
}))

const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  createTask: vi.fn(),
  listTasks: vi.fn(),
  getTask: vi.fn(),
  updateTask: vi.fn(),
  moveTaskDetailed: vi.fn(),
  softDeleteTask: vi.fn(),
  resolveTaskKey: vi.fn(),
  ensureTaskSettings: vi.fn(),
  updateTaskSettings: vi.fn(),
  notifyTaskAssigned: vi.fn(),
  notifyTaskFollowers: vi.fn(),
  requireLinkableConversation: vi.fn(),
  publishTasksChanged: vi.fn(),
  requireAuth: vi.fn(),
  getProjectById: vi.fn(),
  resolveProjectRole: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('getQuery', () => state.query)
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)

vi.mock('~/server/utils/task-access', () => ({
  requireTasksAccess: mocks.requireTasksAccess,
  requireLinkableConversation: mocks.requireLinkableConversation,
  requireTaskSpace: async (e: never) => {
    const access = await mocks.requireTasksAccess(e)
    return { ...access, space: access.project.id }
  },
}))
vi.mock('~/server/services/tasks/resolve', () => ({ resolveTaskKey: mocks.resolveTaskKey }))
vi.mock('~/server/services/tasks/tasks', () => ({
  createTask: mocks.createTask,
  createTaskDetailed: async (...args: unknown[]) => ({
    task: await mocks.createTask(...args),
    mentionedUserIds: [],
  }),
  listTasks: mocks.listTasks,
  getTask: mocks.getTask,
  updateTask: mocks.updateTask,
  moveTaskDetailed: mocks.moveTaskDetailed,
  softDeleteTask: mocks.softDeleteTask,
}))
vi.mock('~/server/services/tasks/settings', () => ({
  ensureTaskSettings: mocks.ensureTaskSettings,
  updateTaskSettings: mocks.updateTaskSettings,
}))
vi.mock('~/server/utils/task-realtime', () => ({
  notifyTaskAssigned: mocks.notifyTaskAssigned,
  notifyTaskFollowers: mocks.notifyTaskFollowers,
  publishTasksChanged: mocks.publishTasksChanged,
  // The real fan-out, over the mocked notifiers (the route calls this one helper after an update).
  notifyAfterTaskUpdate: async (params: {
    task: { status: string }
    projectId: string
    actor: { id: string; name: string }
    addedAssigneeIds: string[]
    mentionedUserIds: string[]
    changed: { status: boolean; assignees: boolean }
  }) => {
    const { task, projectId, actor, addedAssigneeIds, mentionedUserIds, changed } = params
    if (addedAssigneeIds.length)
      await mocks.notifyTaskAssigned({ task, projectId, assigneeIds: addedAssigneeIds, actor })
    const follow = { task, projectId, actor, exclude: [...addedAssigneeIds, ...mentionedUserIds] }
    if (changed.status)
      await mocks.notifyTaskFollowers({
        ...follow,
        event: { kind: 'status', statusLabel: (await import('~/lib/tasks')).TASK_STATUS_LABELS[task.status as 'todo'] },
      })
    if (changed.assignees) await mocks.notifyTaskFollowers({ ...follow, event: { kind: 'assignees' } })
  },
}))
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: mocks.requireAuth,
}))
vi.mock('~/server/utils/project-access', () => ({
  getProjectById: mocks.getProjectById,
  resolveProjectRole: mocks.resolveProjectRole,
}))
vi.mock('~/server/utils/validation', () => ({
  validateBody: vi.fn(async () => state.body),
  validateQuery: vi.fn(() => state.query),
}))

const route = async (path: string) => (await import(`~/server/api/tasks/${path}`)).default as (e: never) => unknown
const event = {} as never

const project = { id: 'p1', organizationId: 'o1', name: 'Veerify', settings: { tasksEnabled: true } }
const session = { user: { id: 'u1', name: 'Mara' } }
const dto = { id: 't1', projectId: 'p1', key: 'VEER-1', title: 'Fix' }

beforeEach(() => {
  vi.clearAllMocks()
  state.params = { projectId: 'p1', taskRef: 'VEER-1', ref: 'VEER-1' }
  state.body = {}
  state.query = {}
  state.status = 200
  mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'member', canManage: false })
})

describe('task routes', () => {
  it('create returns 201 and publishes', async () => {
    state.body = { title: 'Fix' }
    mocks.createTask.mockResolvedValue(dto)
    const handler = await route('projects/[projectId]/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: dto })
    expect(state.status).toBe(201)
    expect(mocks.createTask).toHaveBeenCalledWith(project, 'u1', { title: 'Fix' })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('create checks a linked Inbox conversation against the caller and the project before creating', async () => {
    state.body = { title: 'From inbox', inboxConversationId: 'c1' }
    mocks.requireLinkableConversation.mockRejectedValueOnce(
      Object.assign(new Error('Bad Request'), { statusCode: 400 })
    )
    const handler = await route('projects/[projectId]/index.post')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.requireLinkableConversation).toHaveBeenCalledWith('c1', 'u1', 'p1')
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  it('create notifies the assignees', async () => {
    state.body = { title: 'Fix', assigneeIds: ['u2'] }
    mocks.createTask.mockResolvedValue(dto)
    const handler = await route('projects/[projectId]/index.post')
    await handler(event)
    expect(mocks.notifyTaskAssigned).toHaveBeenCalledWith({
      task: dto,
      projectId: 'p1',
      assigneeIds: ['u2'],
      actor: { id: 'u1', name: 'Mara' },
    })
  })

  it('list passes the query and the caller', async () => {
    state.query = { board: '1' }
    mocks.listTasks.mockResolvedValue([dto])
    const handler = await route('projects/[projectId]/index.get')
    await expect(handler(event)).resolves.toEqual({ success: true, data: [dto] })
    expect(mocks.listTasks).toHaveBeenCalledWith('p1', 'u1', { board: '1' })
  })

  it('patch with the client save timeout refuses to apply after that deadline (minus a margin)', async () => {
    state.body = { title: 'Later' }
    mocks.getTask.mockResolvedValue(dto)
    mocks.updateTask.mockResolvedValue({ task: dto, addedAssigneeIds: [], mentionedUserIds: [], changed: {} })
    const handler = await route('projects/[projectId]/[taskRef]/index.patch')
    const before = Date.now()
    await handler({ node: { req: { headers: { 'x-veerify-save-timeout': '20000' } } } } as never)
    const options = mocks.updateTask.mock.calls.at(-1)?.[4] as { notAfter: number }
    expect(options.notAfter).toBeGreaterThanOrEqual(before + 18_000)
    expect(options.notAfter).toBeLessThanOrEqual(Date.now() + 18_000)
    // Without it (API clients), no deadline.
    await handler(event)
    expect(mocks.updateTask.mock.calls.at(-1)).toHaveLength(4)
  })

  it('patch with new assignees notifies only the added ids', async () => {
    state.body = { assigneeIds: ['u2', 'u3'] }
    mocks.getTask.mockResolvedValue(dto)
    mocks.updateTask.mockResolvedValue({
      task: dto,
      addedAssigneeIds: ['u3'],
      mentionedUserIds: [],
      changed: { status: false, assignees: true },
    })
    const handler = await route('projects/[projectId]/[taskRef]/index.patch')
    await expect(handler(event)).resolves.toEqual({ success: true, data: dto })
    expect(mocks.updateTask).toHaveBeenCalledWith('p1', 't1', 'u1', state.body)
    expect(mocks.notifyTaskAssigned).toHaveBeenCalledWith({
      task: dto,
      projectId: 'p1',
      assigneeIds: ['u3'],
      actor: { id: 'u1', name: 'Mara' },
    })
    // Followers hear about the assignee change; the new assignee already got task_assigned.
    expect(mocks.notifyTaskFollowers).toHaveBeenCalledTimes(1)
    expect(mocks.notifyTaskFollowers).toHaveBeenCalledWith({
      task: dto,
      projectId: 'p1',
      actor: { id: 'u1', name: 'Mara' },
      exclude: ['u3'],
      event: { kind: 'assignees' },
    })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('get of a missing ref is 404', async () => {
    mocks.getTask.mockResolvedValue(null)
    const handler = await route('projects/[projectId]/[taskRef]/index.get')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('patch, move and delete of a missing ref are 404 and publish nothing', async () => {
    mocks.getTask.mockResolvedValue(null)
    state.body = { status: 'todo' }
    for (const path of [
      'projects/[projectId]/[taskRef]/index.patch',
      'projects/[projectId]/[taskRef]/move.post',
      'projects/[projectId]/[taskRef]/index.delete',
    ]) {
      const handler = await route(path)
      await expect(handler(event), path).rejects.toMatchObject({ statusCode: 404 })
    }
    expect(mocks.publishTasksChanged).not.toHaveBeenCalled()
  })

  it('move and delete publish', async () => {
    mocks.getTask.mockResolvedValue(dto)
    mocks.moveTaskDetailed.mockResolvedValue({ task: { ...dto, status: 'todo' }, statusChanged: true })
    state.body = { status: 'todo', beforeId: 't0' }
    await (
      await route('projects/[projectId]/[taskRef]/move.post')
    )(event)
    expect(mocks.moveTaskDetailed).toHaveBeenCalledWith('p1', 't1', state.body, 'u1')
    expect(mocks.notifyTaskFollowers).toHaveBeenCalledWith({
      task: { ...dto, status: 'todo' },
      projectId: 'p1',
      actor: { id: 'u1', name: 'Mara' },
      event: { kind: 'status', statusLabel: 'Todo' },
    })
    await (
      await route('projects/[projectId]/[taskRef]/index.delete')
    )(event)
    expect(mocks.softDeleteTask).toHaveBeenCalledWith('p1', 't1', 'u1')
    expect(mocks.publishTasksChanged).toHaveBeenCalledTimes(2)
  })

  it('a move inside the same column tells no follower', async () => {
    mocks.getTask.mockResolvedValue(dto)
    mocks.moveTaskDetailed.mockResolvedValue({ task: dto, statusChanged: false })
    state.body = { status: 'todo', beforeId: 't0' }
    await (
      await route('projects/[projectId]/[taskRef]/move.post')
    )(event)
    expect(mocks.notifyTaskFollowers).not.toHaveBeenCalled()
  })

  it('settings.get ensures the settings row', async () => {
    mocks.ensureTaskSettings.mockResolvedValue({ projectId: 'p1', key: 'VEER' })
    const handler = await route('projects/[projectId]/settings.get')
    await expect(handler(event)).resolves.toEqual({ success: true, data: { projectId: 'p1', key: 'VEER' } })
    expect(mocks.ensureTaskSettings).toHaveBeenCalledWith(project)
  })

  it('settings.put requires a project admin', async () => {
    state.body = { key: 'APP' }
    mocks.updateTaskSettings.mockResolvedValue({ projectId: 'p1', key: 'APP' })
    const handler = await route('projects/[projectId]/settings.put')
    await handler(event)
    expect(mocks.requireTasksAccess).toHaveBeenCalledWith(event, { admin: true })
    expect(mocks.ensureTaskSettings).toHaveBeenCalledWith(project)
    expect(mocks.updateTaskSettings).toHaveBeenCalledWith('p1', 'o1', { key: 'APP' })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  describe('resolve', () => {
    beforeEach(() => {
      mocks.requireAuth.mockResolvedValue({ ...session, session: { activeOrganizationId: 'o1' } })
    })

    it('returns where the key leads for the caller in the active organization', async () => {
      mocks.resolveTaskKey.mockResolvedValue({ projectId: 'p2', taskId: 't9', key: 'APP-3' })
      const handler = await route('resolve/[ref].get')
      await expect(handler(event)).resolves.toEqual({
        success: true,
        data: { projectId: 'p2', taskId: 't9', key: 'APP-3' },
      })
      expect(mocks.resolveTaskKey).toHaveBeenCalledWith('u1', 'o1', 'VEER-1', {})
    })

    it('looks only in the project a link names', async () => {
      state.query = { project: 'p9' }
      mocks.resolveTaskKey.mockResolvedValue({ projectId: 'p2', taskId: 't9', key: 'APP-3' })
      const handler = await route('resolve/[ref].get')
      await handler(event)
      expect(mocks.resolveTaskKey).toHaveBeenCalledWith('u1', 'o1', 'VEER-1', { projectId: 'p9' })
    })

    it('passes a null organization when the session has none (personal keys still resolve)', async () => {
      mocks.requireAuth.mockResolvedValue({ ...session, session: {} })
      state.params.ref = 'ME-3'
      mocks.resolveTaskKey.mockResolvedValue({ projectId: 'personal', taskId: 't3', key: 'ME-3' })
      const handler = await route('resolve/[ref].get')
      await expect(handler(event)).resolves.toMatchObject({ data: { projectId: 'personal', key: 'ME-3' } })
      expect(mocks.resolveTaskKey).toHaveBeenCalledWith('u1', null, 'ME-3', {})
    })

    it('returns 404 when nothing the caller can open matches', async () => {
      mocks.resolveTaskKey.mockResolvedValue(null)
      const handler = await route('resolve/[ref].get')
      await expect(handler(event)).rejects.toMatchObject({
        statusCode: 404,
        data: { error: { message: 'Task not found' } },
      })
    })
  })
})

describe('saveDeadline', async () => {
  const { saveDeadline } = await import('~/server/utils/task-save-deadline')
  it('takes the earlier of the timeout from arrival and the deadline in server time, minus the margin', () => {
    const now = 1_000_000_000
    expect(saveDeadline({ 'x-veerify-save-timeout': '20000' }, now)).toBe(now + 18_000)
    // Held up on the way: the client's deadline (server clock) is nearly over on arrival.
    expect(saveDeadline({ 'x-veerify-save-timeout': '20000', 'x-veerify-save-deadline': String(now + 500) }, now)).toBe(
      now - 1_500
    )
    // An implausible deadline never extends the timeout.
    expect(
      saveDeadline({ 'x-veerify-save-timeout': '20000', 'x-veerify-save-deadline': String(now + 999_999_999) }, now)
    ).toBe(now + 18_000)
    expect(saveDeadline({}, now)).toBeUndefined()
  })
})
