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
  notifyTaskFollowers: vi.fn(),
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
vi.mock('~/server/utils/task-access', () => ({
  requireTasksAccess: mocks.requireTasksAccess,
  requireTaskSpace: async (e: never) => {
    const access = await mocks.requireTasksAccess(e)
    return { ...access, space: access.project.id }
  },
}))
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
  notifyTaskFollowers: mocks.notifyTaskFollowers,
  publishTasksChanged: mocks.publishTasksChanged,
  // Mirrors the production helper's fan-out over the mocked notifiers (the route calls this one helper after an
  // update), so route tests can assert the individual notifier calls. Only this mirror exercises the fan-out here.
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
    if (mentionedUserIds.length) {
      await mocks.notifyTaskMentioned({
        task,
        projectId,
        userIds: mentionedUserIds,
        actor,
        excerpt: (task as { description?: string }).description,
      })
    }
    const follow = { task, projectId, actor, exclude: [...addedAssigneeIds, ...mentionedUserIds] }
    if (changed.status)
      await mocks.notifyTaskFollowers({
        ...follow,
        event: { kind: 'status', statusLabel: (await import('~/lib/tasks')).TASK_STATUS_LABELS[task.status as 'todo'] },
      })
    if (changed.assignees) await mocks.notifyTaskFollowers({ ...follow, event: { kind: 'assignees' } })
  },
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
    expect(mocks.updateEpic).toHaveBeenCalledWith('p1', 'e1', { status: 'closed' }, 'u1')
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

describe('routes under a task', () => {
  it('an unknown taskRef is 404 before any service call', async () => {
    mocks.getTask.mockResolvedValue(null)
    state.body = { body: 'hi' }
    const handler = await route('projects/[projectId]/[taskRef]/comments/index.post')
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.getTask).toHaveBeenCalledWith('p1', 'VEER-1', 'u1')
    expect(mocks.createTaskComment).not.toHaveBeenCalled()
  })

  it('comment post returns 201, publishes and notifies only the mentioned ids', async () => {
    state.body = { body: '@[Ann](user:u2) look', internal: true }
    const comment = { id: 'c1', body: '@[Ann](user:u2) look', internal: true }
    mocks.createTaskComment.mockResolvedValue({ comment, mentionedUserIds: ['u2'] })
    const handler = await route('projects/[projectId]/[taskRef]/comments/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: comment })
    expect(state.status).toBe(201)
    expect(mocks.createTaskComment).toHaveBeenCalledWith('p1', 't1', 'u1', state.body)
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
    expect(mocks.notifyTaskMentioned).toHaveBeenCalledWith({
      task,
      projectId: 'p1',
      userIds: ['u2'],
      actor,
      excerpt: comment.body,
    })
    // Followers hear about the comment (internal too), except the people it mentions.
    expect(mocks.notifyTaskFollowers).toHaveBeenCalledWith({
      task,
      projectId: 'p1',
      actor,
      event: { kind: 'comment', body: comment.body },
      exclude: ['u2'],
    })
  })

  it('a comment edit without new mentions notifies nobody', async () => {
    state.body = { body: 'edited' }
    mocks.updateTaskComment.mockResolvedValue({ comment: { id: 'c1', body: 'edited' }, mentionedUserIds: [] })
    const handler = await route('projects/[projectId]/[taskRef]/comments/[commentId].patch')
    await handler(event)
    expect(mocks.updateTaskComment).toHaveBeenCalledWith('p1', 't1', 'c1', 'u1', { body: 'edited' })
    expect(mocks.notifyTaskMentioned).not.toHaveBeenCalled()
  })

  it('comment delete passes canManage from the access check', async () => {
    mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'admin', canManage: true })
    const handler = await route('projects/[projectId]/[taskRef]/comments/[commentId].delete')
    await handler(event)
    expect(mocks.deleteTaskComment).toHaveBeenCalledWith('p1', 't1', 'c1', { id: 'u1', canManage: true })
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('feedback link returns 201 with the linked posts', async () => {
    state.body = { feedbackId: 'f1' }
    mocks.linkTaskFeedback.mockResolvedValue(true)
    mocks.listTaskFeedback.mockResolvedValue([{ id: 'f1' }])
    const handler = await route('projects/[projectId]/[taskRef]/feedback/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: [{ id: 'f1' }] })
    expect(state.status).toBe(201)
    expect(mocks.linkTaskFeedback).toHaveBeenCalledWith('p1', 't1', 'f1', 'u1')
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('linking an already linked post publishes nothing', async () => {
    state.body = { feedbackId: 'f1' }
    mocks.linkTaskFeedback.mockResolvedValue(false)
    mocks.listTaskFeedback.mockResolvedValue([{ id: 'f1' }])
    const handler = await route('projects/[projectId]/[taskRef]/feedback/index.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: [{ id: 'f1' }] })
    expect(mocks.publishTasksChanged).not.toHaveBeenCalled()
  })

  it('feedback unlink passes the task and the post', async () => {
    const handler = await route('projects/[projectId]/[taskRef]/feedback/[feedbackId].delete')
    await handler(event)
    expect(mocks.unlinkTaskFeedback).toHaveBeenCalledWith('p1', 't1', 'f1', 'u1')
  })

  it('feedback/complete returns the changed posts and publishes', async () => {
    const changed = [{ id: 'f1', status: 'completed' }]
    mocks.completeLinkedFeedback.mockResolvedValue(changed)
    const handler = await route('projects/[projectId]/[taskRef]/feedback/complete.post')
    await expect(handler(event)).resolves.toEqual({ success: true, data: changed })
    expect(mocks.completeLinkedFeedback).toHaveBeenCalledWith('p1', 't1', actor)
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('activity and links list for the resolved task', async () => {
    mocks.listTaskActivity.mockResolvedValue([])
    mocks.listTaskLinks.mockResolvedValue([])
    await (
      await route('projects/[projectId]/[taskRef]/activity.get')
    )(event)
    await (
      await route('projects/[projectId]/[taskRef]/links/index.get')
    )(event)
    expect(mocks.listTaskActivity).toHaveBeenCalledWith('p1', 't1')
    expect(mocks.listTaskLinks).toHaveBeenCalledWith('p1', 't1')
  })

  it('link add returns 201 and remove targets the task', async () => {
    state.body = { url: 'https://example.com' }
    mocks.addTaskLink.mockResolvedValue({ id: 'l1' })
    await (
      await route('projects/[projectId]/[taskRef]/links/index.post')
    )(event)
    expect(state.status).toBe(201)
    expect(mocks.addTaskLink).toHaveBeenCalledWith('p1', 't1', 'u1', { url: 'https://example.com' })
    state.params.linkId = 'l1'
    await (
      await route('projects/[projectId]/[taskRef]/links/[linkId].delete')
    )(event)
    expect(mocks.removeTaskLink).toHaveBeenCalledWith('p1', 't1', 'l1')
  })

  it('task patch with a description notifies the newly mentioned ids', async () => {
    state.body = { description: '@[Ann](user:u2)' }
    const updated = { ...task, description: '@[Ann](user:u2)' }
    mocks.updateTask.mockResolvedValue({
      task: updated,
      addedAssigneeIds: [],
      mentionedUserIds: ['u2'],
      changed: { status: false, assignees: false },
    })
    await (
      await route('projects/[projectId]/[taskRef]/index.patch')
    )(event)
    expect(mocks.notifyTaskAssigned).not.toHaveBeenCalled()
    expect(mocks.notifyTaskMentioned).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: ['u2'], excerpt: '@[Ann](user:u2)' })
    )
  })

  it('task create notifies people mentioned in the description', async () => {
    state.body = { title: 'Fix', description: '@[Ann](user:u2)' }
    const created = { ...task, description: '@[Ann](user:u2)' }
    mocks.createTaskDetailed.mockResolvedValue({ task: created, mentionedUserIds: ['u2'] })
    await (
      await route('projects/[projectId]/index.post')
    )(event)
    expect(state.status).toBe(201)
    expect(mocks.notifyTaskMentioned).toHaveBeenCalledWith(expect.objectContaining({ userIds: ['u2'] }))
  })
})
