import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  notifyUser: vi.fn(async (_userId: string, _params: unknown) => null as unknown),
  publishRealtime: vi.fn(async () => {}),
  filterProjectAccess: vi.fn(async (_projectId: string, userIds: string[]) => userIds),
  followersToNotify: vi.fn(async () => [] as string[]),
  mayNotifyAboutTask: vi.fn<typeof import('~/server/services/tasks/followers').mayNotifyAboutTask>(async () => true),
}))

vi.mock('~/server/utils/project-access', () => ({ filterProjectAccess: mocks.filterProjectAccess }))
// The locked path (its access check is covered by tests/integration/task-11a-access-races.test.ts) is mocked here:
// these tests only check what is handed to it.
const lockedCalls: Array<{ projectId: string; userId: string }> = []
vi.mock('~/server/services/tasks/locked-notification', () => ({
  notifyProjectMemberLocked: async (projectId: string, { userId, ...params }: { userId: string }) => {
    lockedCalls.push({ projectId, userId })
    await mocks.notifyUser(userId, params)
    return true
  },
}))

vi.mock('~/server/utils/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('~/server/services/tasks/followers', () => ({
  followersToNotify: mocks.followersToNotify,
  mayNotifyAboutTask: mocks.mayNotifyAboutTask,
}))
vi.mock('~/server/services/realtime', () => ({
  publishRealtime: mocks.publishRealtime,
  projectChannel: (projectId: string) => `project:${projectId}`,
}))

const { notifyTaskAssigned, notifyTaskFollowers, notifyTaskMentioned, publishTasksChanged } =
  await import('~/server/utils/task-realtime')

const task = { id: 't3', key: 'VEER-3', title: 'Fix the login page' } as never
const actor = { id: 'u-actor', name: 'Mara' }

beforeEach(() => {
  lockedCalls.length = 0
  mocks.notifyUser.mockReset()
  mocks.notifyUser.mockResolvedValue(null)
  mocks.publishRealtime.mockReset()
  mocks.filterProjectAccess.mockReset()
  mocks.filterProjectAccess.mockImplementation(async (_projectId: string, userIds: string[]) => userIds)
  mocks.followersToNotify.mockReset()
  mocks.followersToNotify.mockResolvedValue([])
  mocks.mayNotifyAboutTask.mockReset()
  mocks.mayNotifyAboutTask.mockResolvedValue(true)
})

describe('notifyTaskAssigned', () => {
  it('sends nothing for a self-assignment', async () => {
    await notifyTaskAssigned({ task, projectId: 'p1', assigneeIds: ['u-actor'], actor })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('notifies each other assignee with a link to the task', async () => {
    await notifyTaskAssigned({ task, projectId: 'p1', assigneeIds: ['u1', 'u-actor', 'u2'], actor })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(2)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u1', {
      type: 'task_assigned',
      title: 'Mara assigned you VEER-3',
      body: 'Fix the login page',
      link: '/tasks/VEER-3',
      projectId: 'p1',
      actorUserId: 'u-actor',
      actorName: 'Mara',
    })
    expect(mocks.notifyUser).toHaveBeenCalledWith('u2', expect.objectContaining({ link: '/tasks/VEER-3' }))
  })

  it('hands each other assignee and the project to the locked path, which checks access', async () => {
    await notifyTaskAssigned({ task, projectId: 'p1', assigneeIds: ['u2', 'u-actor', 'u1'], actor })
    expect(lockedCalls).toEqual([
      { projectId: 'p1', userId: 'u2' },
      { projectId: 'p1', userId: 'u1' },
    ])
  })

  it('does not reject when notifying throws', async () => {
    mocks.notifyUser.mockRejectedValue(new Error('db down'))
    await expect(
      notifyTaskAssigned({ task, projectId: 'p1', assigneeIds: ['u1', 'u2'], actor })
    ).resolves.toBeUndefined()
    expect(mocks.notifyUser).toHaveBeenCalledTimes(2)
  })
})

describe('publishTasksChanged', () => {
  it('publishes tasks.changed on the project channel', async () => {
    await publishTasksChanged('p1')
    expect(mocks.publishRealtime).toHaveBeenCalledWith('project:p1', { type: 'tasks.changed', projectId: 'p1' })
  })
})

describe('notifyTaskMentioned', () => {
  it('skips the actor and sends task_mention with the plain-text excerpt', async () => {
    await notifyTaskMentioned({
      task,
      projectId: 'p1',
      userIds: ['u1', 'u-actor'],
      actor,
      excerpt: '@[Ann](user:u1) can you look?',
    })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u1', {
      type: 'task_mention',
      title: 'Mara mentioned you in VEER-3',
      body: '@Ann can you look?',
      link: '/tasks/VEER-3',
      projectId: 'p1',
      actorUserId: 'u-actor',
      actorName: 'Mara',
    })
  })

  it('cuts long excerpts to 200 characters', async () => {
    await notifyTaskMentioned({ task, projectId: 'p1', userIds: ['u1'], actor, excerpt: 'x'.repeat(500) })
    const body = (mocks.notifyUser.mock.calls[0] as unknown as [string, { body: string }])[1].body
    expect(body).toHaveLength(200)
  })

  it('checks access again and skips people who can no longer open the project', async () => {
    mocks.filterProjectAccess.mockResolvedValue(['u2'])
    await notifyTaskMentioned({ task, projectId: 'p1', userIds: ['u1', 'u2', 'u-actor'], actor, excerpt: 'hi' })
    expect(mocks.filterProjectAccess).toHaveBeenCalledWith('p1', ['u1', 'u2'])
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u2', expect.objectContaining({ type: 'task_mention' }))
  })

  it('sends nothing and does not reject when the access check fails', async () => {
    mocks.filterProjectAccess.mockRejectedValue(new Error('db down'))
    await expect(
      notifyTaskMentioned({ task, projectId: 'p1', userIds: ['u1'], actor, excerpt: 'hi' })
    ).resolves.toBeUndefined()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('does not reject when notifying throws', async () => {
    mocks.notifyUser.mockRejectedValue(new Error('db down'))
    await expect(
      notifyTaskMentioned({ task, projectId: 'p1', userIds: ['u1'], actor, excerpt: 'hi' })
    ).resolves.toBeUndefined()
  })
})

describe('notifyTaskFollowers', () => {
  it('asks for followers without the actor and the excluded people, and tells each of them', async () => {
    mocks.followersToNotify.mockResolvedValue(['u1', 'u2'])
    await notifyTaskFollowers({
      task,
      projectId: 'p1',
      actor,
      event: { kind: 'status', statusLabel: 'Done' },
      exclude: ['u3'],
    })
    expect(mocks.followersToNotify).toHaveBeenCalledWith({ taskId: 't3', exclude: ['u-actor', 'u3'] })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(2)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u1', {
      type: 'task_activity',
      title: 'Mara moved VEER-3 to Done',
      body: 'Fix the login page',
      link: '/tasks/VEER-3?project=p1',
      projectId: 'p1',
      actorUserId: 'u-actor',
      actorName: 'Mara',
    })
  })

  it('skips a follower who may no longer hear about the task, checked right before each notification', async () => {
    mocks.followersToNotify.mockResolvedValue(['u1', 'u2'])
    mocks.mayNotifyAboutTask.mockImplementation(
      async (_taskId: string, _projectId: string, userId: string) => userId === 'u2'
    )
    await notifyTaskFollowers({ task, projectId: 'p1', actor, event: { kind: 'assignees' } })
    expect(mocks.mayNotifyAboutTask).toHaveBeenCalledWith('t3', 'p1', 'u1')
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u2', expect.objectContaining({ type: 'task_activity' }))
  })

  it('words comments and assignee changes', async () => {
    mocks.followersToNotify.mockResolvedValue(['u1'])
    await notifyTaskFollowers({ task, projectId: 'p1', actor, event: { kind: 'comment', body: '@[Ann](user:u9) hi' } })
    await notifyTaskFollowers({ task, projectId: 'p1', actor, event: { kind: 'assignees' } })
    const calls = mocks.notifyUser.mock.calls as unknown as [string, { title: string; body: string }][]
    expect(calls[0]![1]).toMatchObject({ title: 'Mara commented on VEER-3', body: '@Ann hi' })
    expect(calls[1]![1]).toMatchObject({ title: 'Mara changed the assignees of VEER-3', body: 'Fix the login page' })
  })

  it('still tells the next followers when telling one of them fails', async () => {
    mocks.followersToNotify.mockResolvedValue(['u1', 'u2'])
    mocks.mayNotifyAboutTask.mockImplementation(async (_taskId: string, _projectId: string, userId: string) => {
      if (userId === 'u1') throw new Error('db down')
      return true
    })
    await notifyTaskFollowers({ task, projectId: 'p1', actor, event: { kind: 'assignees' } })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith('u2', expect.objectContaining({ type: 'task_activity' }))
  })

  it('does not reject when looking up followers fails', async () => {
    mocks.followersToNotify.mockRejectedValue(new Error('db down'))
    await expect(
      notifyTaskFollowers({ task, projectId: 'p1', actor, event: { kind: 'assignees' } })
    ).resolves.toBeUndefined()
  })
})
