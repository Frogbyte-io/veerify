import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
}))

const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  requireAuthWithOrganization: vi.fn(),
  getTask: vi.fn(),
  resolveTaskKey: vi.fn(),
  applyTaskDependencyChanges: vi.fn(),
  dependencyInfoOfTasks: vi.fn(),
  publishTasksChanged: vi.fn(),
  listTasksAcross: vi.fn(),
  resolveTaskListScope: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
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
vi.mock('~/server/utils/project-context', () => ({ requireAuthWithOrganization: mocks.requireAuthWithOrganization }))
vi.mock('~/server/services/tasks/tasks', () => ({ getTask: mocks.getTask, listTasksAcross: mocks.listTasksAcross }))
vi.mock('~/server/utils/task-list-scope', () => ({ resolveTaskListScope: mocks.resolveTaskListScope }))
vi.mock('~/server/services/tasks/resolve', () => ({ resolveTaskKey: mocks.resolveTaskKey }))
vi.mock('~/server/services/tasks/dependencies', () => ({
  applyTaskDependencyChanges: mocks.applyTaskDependencyChanges,
  dependencyInfoOfTasks: mocks.dependencyInfoOfTasks,
}))
vi.mock('~/server/utils/task-realtime', () => ({ publishTasksChanged: mocks.publishTasksChanged }))
vi.mock('~/server/utils/validation', () => ({
  validateBody: vi.fn(async () => state.body),
  validateQuery: vi.fn(() => state.query),
}))

const route = async (path: string) => (await import(`~/server/api/tasks/${path}`)).default as (e: never) => unknown
const event = {} as never

const project = { id: 'p1', organizationId: 'o1', name: 'Acme', settings: { tasksEnabled: true } }
const session = { user: { id: 'u1', name: 'Alex' } }
const task = { id: 't1', projectId: 'p1', ownerUserId: null, status: 'todo', key: 'ACME-1' }
const info = { needs: [], unlocks: [], needsHidden: 0, readiness: 'ready' }

beforeEach(() => {
  vi.clearAllMocks()
  state.params = { projectId: 'p1', taskRef: 'ACME-1' }
  mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'member', canManage: false })
  mocks.getTask.mockResolvedValue(task)
  mocks.dependencyInfoOfTasks.mockResolvedValue(new Map([['t1', info]]))
  mocks.resolveTaskKey.mockImplementation(async (_u: string, _o: string, ref: string) =>
    ref === 'ACME-2' ? { projectId: 'p1', taskId: 't2', key: 'ACME-2' } : null
  )
})

const added = (change: object) => ({
  results: [{ ...change, outcome: 'added', taskKey: 'ACME-1', needsKey: 'ACME-2' }],
  spaces: [{ kind: 'project', projectId: 'p1' }],
  changed: true,
})

describe('dependency routes', () => {
  it('GET candidates searches the task workspace (not the active one) and leaves out the task itself', async () => {
    state.query = { q: 'acme' }
    mocks.resolveTaskListScope.mockResolvedValue({ projectIds: ['p1', 'p2'] })
    mocks.listTasksAcross.mockResolvedValue({
      tasks: [
        { ...task, title: 'Self', extra: 1 },
        { id: 't2', key: 'ACME-2', title: 'Two', status: 'todo', projectId: 'p2', ownerUserId: null, extra: 1 },
      ],
      hasMore: false,
    })
    const result = await (await route('projects/[projectId]/[taskRef]/dependencies/candidates.get'))(event)
    expect(mocks.resolveTaskListScope).toHaveBeenCalledWith('o1', 'u1', undefined)
    expect(mocks.requireAuthWithOrganization).not.toHaveBeenCalled()
    expect(mocks.listTasksAcross).toHaveBeenCalledWith(
      expect.objectContaining({ projectIds: ['p1', 'p2'], personalOwnerId: null, filters: { q: 'acme' } })
    )
    expect(result).toEqual({
      success: true,
      data: { tasks: [{ id: 't2', key: 'ACME-2', title: 'Two', status: 'todo', projectId: 'p2' }] },
    })
  })

  it('GET answers the task dependencies for the caller', async () => {
    await expect((await route('projects/[projectId]/[taskRef]/dependencies/index.get'))(event)).resolves.toEqual({
      success: true,
      data: info,
    })
    expect(mocks.dependencyInfoOfTasks).toHaveBeenCalledWith([task], 'u1')
  })

  it('POST needs resolves the key in the task workspace and links this task as needing it', async () => {
    state.body = { needs: 'ACME-2' }
    mocks.applyTaskDependencyChanges.mockImplementation(async (_u: string, changes: object[]) => added(changes[0]!))
    const result = await (await route('projects/[projectId]/[taskRef]/dependencies/index.post'))(event)
    expect(mocks.resolveTaskKey).toHaveBeenCalledWith('u1', 'o1', 'ACME-2')
    expect(mocks.applyTaskDependencyChanges).toHaveBeenCalledWith(
      'u1',
      [{ action: 'add', taskId: 't1', needsTaskId: 't2' }],
      { organizationId: 'o1' }
    )
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith({ kind: 'project', projectId: 'p1' })
    expect(result).toMatchObject({ data: { outcome: 'added', readiness: 'ready' } })
  })

  it('POST unlocks turns the pair around; an unknown key is 404 before any write', async () => {
    state.body = { unlocks: 'ACME-2' }
    mocks.applyTaskDependencyChanges.mockImplementation(async (_u: string, changes: object[]) => added(changes[0]!))
    await (
      await route('projects/[projectId]/[taskRef]/dependencies/index.post')
    )(event)
    expect(mocks.applyTaskDependencyChanges.mock.calls[0]![1]).toEqual([
      { action: 'add', taskId: 't2', needsTaskId: 't1' },
    ])
    state.body = { needs: 'ACME-9' }
    await expect((await route('projects/[projectId]/[taskRef]/dependencies/index.post'))(event)).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(mocks.applyTaskDependencyChanges).toHaveBeenCalledTimes(1)
  })

  it('a refused change becomes the error it would have had', async () => {
    state.body = { needs: 'ACME-2' }
    mocks.applyTaskDependencyChanges.mockResolvedValue({
      results: [
        {
          action: 'add',
          taskId: 't1',
          needsTaskId: 't2',
          outcome: 'refused',
          error: { code: 'DEPENDENCY_CYCLE', message: 'ACME-2 already needs ACME-1', statusCode: 409 },
        },
      ],
      spaces: [],
      changed: false,
    })
    await expect((await route('projects/[projectId]/[taskRef]/dependencies/index.post'))(event)).rejects.toMatchObject({
      statusCode: 409,
      data: { error: { code: 'DEPENDENCY_CYCLE' } },
    })
  })

  it('DELETE removes in the asked direction', async () => {
    state.params.otherRef = 'ACME-2'
    state.query = { direction: 'unlocks' }
    mocks.applyTaskDependencyChanges.mockImplementation(async (_u: string, changes: object[]) => ({
      results: [{ ...changes[0]!, outcome: 'removed' }],
      spaces: [],
      changed: true,
    }))
    await (
      await route('projects/[projectId]/[taskRef]/dependencies/[otherRef].delete')
    )(event)
    expect(mocks.applyTaskDependencyChanges.mock.calls[0]![1]).toEqual([
      { action: 'remove', taskId: 't2', needsTaskId: 't1' },
    ])
  })

  it('bulk POST resolves keys in the active workspace, keeps the order and reports per change', async () => {
    mocks.requireAuthWithOrganization.mockResolvedValue({ session, organizationId: 'o1' })
    state.body = { add: [{ task: 'ACME-2', needs: 't1' }], remove: [{ task: 'ACME-9', needs: 'ACME-2' }], dryRun: true }
    mocks.applyTaskDependencyChanges.mockImplementation(async (_u: string, changes: { action: string }[]) => ({
      results: changes.map((change) =>
        change.action === 'add'
          ? { ...change, outcome: 'added', taskKey: 'ACME-2', needsKey: 'ACME-1' }
          : {
              ...change,
              outcome: 'refused',
              taskKey: null,
              needsKey: 'ACME-2',
              error: { code: 'NOT_FOUND', message: 'Task not found', statusCode: 404 },
            }
      ),
      spaces: [],
      changed: false,
    }))
    const result = (await (await route('dependencies.post'))(event)) as { data: unknown }
    const [, changes, options] = mocks.applyTaskDependencyChanges.mock.calls[0]!
    expect(options).toEqual({ dryRun: true, organizationId: 'o1' })
    expect(changes).toEqual([
      { action: 'remove', taskId: 'unresolved:ACME-9', needsTaskId: 't2' },
      { action: 'add', taskId: 't2', needsTaskId: 't1' },
    ])
    expect(result.data).toEqual({
      dryRun: true,
      results: [
        {
          action: 'remove',
          task: 'ACME-9',
          needs: 'ACME-2',
          outcome: 'refused',
          error: { code: 'NOT_FOUND', message: 'Task not found', status: 404 },
        },
        { action: 'add', task: 'ACME-2', needs: 'ACME-1', outcome: 'added' },
      ],
    })
  })
})
