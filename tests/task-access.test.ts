import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  project: { id: 'p1', organizationId: 'o1', settings: { tasksEnabled: true } } as Record<string, unknown>,
  role: 'member' as 'member' | 'admin',
  projectId: 'p1',
}))

const httpError = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode, data: { error: { message } } })

vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: vi.fn(async () => ({ user: { id: 'u1' } })),
}))

vi.mock('~/server/utils/project-access', () => ({
  requireProjectRole: vi.fn(async (projectId: string) => {
    if (projectId === 'missing') throw httpError(404, 'Project not found')
    return { project: state.project, role: state.role }
  }),
}))

vi.mock('h3', () => ({
  createError: (input: Record<string, unknown>) => Object.assign(new Error(String(input.statusMessage)), input),
  getRouterParam: () => state.projectId,
}))

const { requireTasksAccess } = await import('~/server/utils/task-access')

const event = {} as never

function messageOf(statusCode: number, message: string) {
  return expect.objectContaining({
    statusCode,
    data: expect.objectContaining({ error: expect.objectContaining({ message }) }),
  })
}

beforeEach(() => {
  state.project = { id: 'p1', organizationId: 'o1', settings: { tasksEnabled: true } }
  state.role = 'member'
  state.projectId = 'p1'
})

describe('requireTasksAccess', () => {
  it('rejects with 403 when the tool is off', async () => {
    state.project = { id: 'p1', organizationId: 'o1', settings: {} }
    await expect(requireTasksAccess(event)).rejects.toEqual(messageOf(403, 'Tasks is not enabled for this project'))
  })

  it('rejects a non-admin with 403 when admin is required', async () => {
    await expect(requireTasksAccess(event, { admin: true })).rejects.toEqual(
      messageOf(403, 'Only project admins can change task settings')
    )
  })

  it('lets a member in with canManage false', async () => {
    await expect(requireTasksAccess(event)).resolves.toMatchObject({
      session: { user: { id: 'u1' } },
      project: state.project,
      role: 'member',
      canManage: false,
    })
  })

  it('lets an admin manage', async () => {
    state.role = 'admin'
    await expect(requireTasksAccess(event, { admin: true })).resolves.toMatchObject({ canManage: true })
  })

  it('propagates 404 for an unknown project', async () => {
    state.projectId = 'missing'
    await expect(requireTasksAccess(event)).rejects.toMatchObject({ statusCode: 404 })
  })
})
