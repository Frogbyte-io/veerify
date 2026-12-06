import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  notifyUser: vi.fn(async () => null as unknown),
  publishRealtime: vi.fn(async () => {}),
}))

vi.mock('~/server/utils/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('~/server/services/realtime', () => ({
  publishRealtime: mocks.publishRealtime,
  projectChannel: (projectId: string) => `project:${projectId}`,
}))

const { notifyTaskAssigned, publishTasksChanged } = await import('~/server/utils/task-realtime')

const task = { id: 't3', key: 'VEER-3', title: 'Fix the login page' } as never
const actor = { id: 'u-actor', name: 'Mara' }

beforeEach(() => {
  mocks.notifyUser.mockReset()
  mocks.notifyUser.mockResolvedValue(null)
  mocks.publishRealtime.mockReset()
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
