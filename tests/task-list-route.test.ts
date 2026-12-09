import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAuthWithOrganization: vi.fn(),
  resolveTaskListScope: vi.fn(),
  listTaskPeople: vi.fn(),
  listTasksAcross: vi.fn(),
  listTaskProjectRefs: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.mock('~/server/utils/project-context', () => ({ requireAuthWithOrganization: mocks.requireAuthWithOrganization }))
vi.mock('~/server/utils/task-list-scope', () => ({
  resolveTaskListScope: mocks.resolveTaskListScope,
  listTaskPeople: mocks.listTaskPeople,
}))
vi.mock('~/server/services/tasks/tasks', () => ({
  listTasksAcross: mocks.listTasksAcross,
  listTaskProjectRefs: mocks.listTaskProjectRefs,
}))
vi.mock('~/server/services/tasks/workspace-project', () => ({ WORKSPACE_PROJECT_NAME: 'No project' }))
vi.mock('~/server/utils/validation', () => ({ validateQuery: vi.fn(() => ({ limit: 1, offset: 0 })) }))

const handler = async () => (await import('~/server/api/tasks/list.get')).default as unknown as (e: unknown) => any

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAuthWithOrganization.mockResolvedValue({ session: { user: { id: 'u1' } }, organizationId: 'o1' })
  mocks.listTasksAcross.mockResolvedValue({ tasks: [], hasMore: false })
  mocks.resolveTaskListScope.mockResolvedValue({
    projects: [
      { id: 'p1', role: 'admin' },
      { id: 'p2', role: 'member' },
      { id: 'ws', role: 'member' },
    ],
    workspaceProject: { id: 'ws' },
    projectIds: ['p1', 'p2', 'ws'],
    personalOwnerId: 'u1',
  })
  mocks.listTaskProjectRefs.mockResolvedValue([
    { id: 'p1', name: 'One', key: 'ONE' },
    { id: 'p2', name: 'Two', key: 'TWO' },
    { id: 'ws', name: 'x', key: 'TEAM' },
  ])
})

describe('GET /api/tasks/list projects', () => {
  it('marks the projects whose Tasks settings the caller may change', async () => {
    const result = await (await handler())({})
    const flags = Object.fromEntries(
      result.data.projects.map((p: { id: string; canManage: boolean }) => [p.id, p.canManage])
    )
    expect(flags).toEqual({ p1: true, p2: false, ws: false, personal: false })
    expect(result.data.projects.find((p: { id: string }) => p.id === 'ws')).toMatchObject({
      name: 'No project',
      isWorkspace: true,
    })
  })
})
