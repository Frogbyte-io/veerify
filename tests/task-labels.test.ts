import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  defaultLabelColor,
  isLabelColor,
  LABEL_COLORS,
  labelNameKey,
  matchLabelsByName,
  normalizeLabelColor,
  normalizeLabelName,
  sortLabels,
} from '~/lib/task-labels'
import { describeTaskActivity } from '~/lib/task-activity'
import { apiErrorCode } from '~/lib/api-error'
import {
  createTaskLabelSchema,
  listTasksQuerySchema,
  allTasksQuerySchema,
  updateTaskLabelSchema,
  createTaskSchema,
  updateTaskSchema,
  updatePersonalTaskSchema,
} from '~/server/utils/task-input'

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  body: {} as Record<string, unknown>,
  status: 200,
}))

const mocks = vi.hoisted(() => ({
  requireTasksAccess: vi.fn(),
  listLabels: vi.fn(),
  createLabel: vi.fn(),
  updateLabel: vi.fn(),
  deleteLabel: vi.fn(),
  publishTasksChanged: vi.fn(),
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('setResponseStatus', (_event: unknown, status: number) => {
  state.status = status
})

vi.mock('~/server/utils/task-access', () => ({ requireTasksAccess: mocks.requireTasksAccess }))
vi.mock('~/server/services/tasks/labels', () => ({
  listLabels: mocks.listLabels,
  createLabel: mocks.createLabel,
  updateLabel: mocks.updateLabel,
  deleteLabel: mocks.deleteLabel,
}))
vi.mock('~/server/utils/task-realtime', () => ({ publishTasksChanged: mocks.publishTasksChanged }))
vi.mock('~/server/utils/validation', () => ({ validateBody: vi.fn(async () => state.body) }))

const route = async (path: string) =>
  (await import(`~/server/api/tasks/projects/[projectId]/labels/${path}`)).default as (e: never) => unknown
const event = {} as never
const project = { id: 'p1', organizationId: 'o1', name: 'Veerify' }
const session = { user: { id: 'u1', name: 'Mara' } }

describe('lib/task-labels', () => {
  it('normalizes names and compares them ignoring case and spacing', () => {
    expect(normalizeLabelName('  Front \t  end ')).toBe('Front end')
    expect(labelNameKey(' FRONT  End')).toBe(labelNameKey('front end'))
  })

  it('accepts only #rrggbb colours, stored lower case', () => {
    expect(normalizeLabelColor('#A1B2C3')).toBe('#a1b2c3')
    expect(isLabelColor('#abc')).toBe(false)
    expect(isLabelColor('red')).toBe(false)
    expect(isLabelColor(null)).toBe(false)
    expect(LABEL_COLORS).toHaveLength(12)
    for (const color of LABEL_COLORS) expect(isLabelColor(color.value)).toBe(true)
  })

  it('picks a stable preset colour from the name', () => {
    expect(defaultLabelColor('Bug')).toBe(defaultLabelColor(' bug '))
    expect(LABEL_COLORS.map((c) => c.value)).toContain(defaultLabelColor('anything'))
  })

  it('sorts by name ignoring case', () => {
    expect(sortLabels([{ name: 'beta' }, { name: 'Alpha' }, { name: 'alpha 2' }]).map((l) => l.name)).toEqual([
      'Alpha',
      'alpha 2',
      'beta',
    ])
    // Names equal but for accents or case still sort the same way whatever the input order.
    expect(sortLabels([{ name: 'Cafe' }, { name: 'Café' }]).map((l) => l.name)).toEqual(
      sortLabels([{ name: 'Café' }, { name: 'Cafe' }]).map((l) => l.name)
    )
  })

  it('describes label activity with names', () => {
    const name = (id: string) => id
    expect(describeTaskActivity({ kind: 'labels_changed', data: { added: ['bug'], removed: [] } }, name)).toBe(
      'added the label "bug"'
    )
    expect(describeTaskActivity({ kind: 'labels_changed', data: { added: ['a', 'b'], removed: ['c'] } }, name)).toBe(
      'added the labels "a" and "b" and removed the label "c"'
    )
    expect(
      describeTaskActivity({ kind: 'moved_to_personal', data: { to: 'ME-3', droppedLabels: ['bug'] } }, name)
    ).toBe('moved it to personal tasks as ME-3, dropping the label "bug"')
    expect(
      describeTaskActivity({ kind: 'moved_to_project', data: { to: 'WEB-4', droppedLabels: ['a', 'b'] } }, name)
    ).toBe('moved it to WEB-4, dropping the labels "a" and "b"')
  })

  it('matches labels by name ignoring case when a task moves, once per target label', () => {
    const current = [
      { id: 'a1', name: 'UI' },
      { id: 'a2', name: 'backend' },
      { id: 'a3', name: 'Zeta' },
    ]
    const targets = [
      { id: 'b1', name: 'ui', color: 'blue' },
      { id: 'b2', name: 'Backend', color: 'red' },
    ]
    const { kept, dropped } = matchLabelsByName(current, targets)
    expect(kept.map((label) => label.id)).toEqual(['b2', 'b1'])
    expect(dropped).toEqual([{ id: 'a3', name: 'Zeta' }])
    expect(matchLabelsByName(current, [])).toEqual({ kept: [], dropped: sortLabels(current) })
    expect(
      matchLabelsByName(
        [
          { id: 'x', name: 'ui' },
          { id: 'y', name: 'UI ' },
        ],
        targets
      ).kept
    ).toHaveLength(1)
  })
})

describe('label input', () => {
  it('normalizes the name and lowercases the colour', () => {
    expect(createTaskLabelSchema.parse({ name: '  Two   words ', color: '#ABCDEF' })).toEqual({
      name: 'Two words',
      color: '#abcdef',
    })
    expect(createTaskLabelSchema.parse({ name: 'No colour' })).toEqual({ name: 'No colour' })
    expect(createTaskLabelSchema.safeParse({ name: '   ' }).success).toBe(false)
    expect(createTaskLabelSchema.safeParse({ name: 'x'.repeat(51) }).success).toBe(false)
    expect(createTaskLabelSchema.safeParse({ name: 'x', color: 'blue' }).success).toBe(false)
    expect(updateTaskLabelSchema.safeParse({}).success).toBe(false)
    expect(updateTaskLabelSchema.parse({ color: '#000000' })).toEqual({ color: '#000000' })
  })

  it('reads UNKNOWN_LABEL from the error shape $fetch gives the client', () => {
    expect(apiErrorCode({ data: { data: { success: false, error: { code: 'UNKNOWN_LABEL' } } } })).toBe('UNKNOWN_LABEL')
  })

  it('takes labelIds or addLabelIds / removeLabelIds on update, not both', () => {
    expect(updateTaskSchema.safeParse({ addLabelIds: ['a'], removeLabelIds: ['b'] }).success).toBe(true)
    expect(updateTaskSchema.safeParse({ labelIds: ['a'], addLabelIds: ['b'] }).success).toBe(false)
    expect(updateTaskSchema.safeParse({ addLabelIds: ['a'], removeLabelIds: ['a'] }).success).toBe(false)
    expect(updatePersonalTaskSchema.parse({ addLabelIds: ['a'] }).addLabelIds).toEqual(['a'])
  })

  it('takes up to 20 unique labelIds on a task', () => {
    expect(createTaskSchema.safeParse({ title: 'x', labelIds: ['a', 'a'] }).success).toBe(false)
    const many = Array.from({ length: 21 }, (_, i) => `l${i}`)
    expect(createTaskSchema.safeParse({ title: 'x', labelIds: many }).success).toBe(false)
    expect(createTaskSchema.parse({ title: 'x', labelIds: many.slice(0, 20) }).labelIds).toHaveLength(20)
  })

  it('parses the labels filter: none alone, or up to 20 ids; All projects has none', () => {
    expect(listTasksQuerySchema.parse({ labels: 'b, a,,a' }).labels).toEqual(['b', 'a'])
    expect(listTasksQuerySchema.parse({ labels: 'none' }).labels).toEqual(['none'])
    expect(listTasksQuerySchema.parse({ labels: '' }).labels).toEqual([])
    expect(listTasksQuerySchema.safeParse({ labels: 'none,a' }).success).toBe(false)
    const many = Array.from({ length: 21 }, (_, i) => `l${i}`).join(',')
    expect(listTasksQuerySchema.safeParse({ labels: many }).success).toBe(false)
    expect('labels' in allTasksQuerySchema.parse({ labels: 'a' })).toBe(false)
  })
})

describe('label routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.params = { projectId: 'p1', labelId: 'l1' }
    state.body = {}
    state.status = 200
    mocks.requireTasksAccess.mockResolvedValue({ session, project, role: 'member', canManage: false })
  })

  it('any member lists labels', async () => {
    mocks.listLabels.mockResolvedValue([{ id: 'l1' }])
    await expect((await route('index.get'))(event)).resolves.toEqual({ success: true, data: [{ id: 'l1' }] })
    expect(mocks.requireTasksAccess).toHaveBeenCalledWith(event)
    expect(mocks.listLabels).toHaveBeenCalledWith('p1')
  })

  it('any member creates a label: 201 and tasks.changed', async () => {
    state.body = { name: 'bug' }
    mocks.createLabel.mockResolvedValue({ id: 'l2', name: 'bug' })
    await expect((await route('index.post'))(event)).resolves.toEqual({
      success: true,
      data: { id: 'l2', name: 'bug' },
    })
    expect(mocks.requireTasksAccess).toHaveBeenCalledWith(event)
    expect(mocks.createLabel).toHaveBeenCalledWith('p1', 'u1', { name: 'bug' })
    expect(state.status).toBe(201)
    expect(mocks.publishTasksChanged).toHaveBeenCalledWith('p1')
  })

  it('rename / recolour and delete require a project admin and publish', async () => {
    state.body = { color: '#000000' }
    mocks.updateLabel.mockResolvedValue({ id: 'l1' })
    await expect((await route('[labelId].patch'))(event)).resolves.toEqual({ success: true, data: { id: 'l1' } })
    expect(mocks.requireTasksAccess).toHaveBeenLastCalledWith(event, { admin: true })
    expect(mocks.updateLabel).toHaveBeenCalledWith('p1', 'l1', { color: '#000000' })

    mocks.deleteLabel.mockResolvedValue({ removedFrom: 3 })
    await expect((await route('[labelId].delete'))(event)).resolves.toEqual({
      success: true,
      data: { removedFrom: 3 },
    })
    expect(mocks.requireTasksAccess).toHaveBeenLastCalledWith(event, { admin: true })
    expect(mocks.publishTasksChanged).toHaveBeenCalledTimes(2)
  })

  it('a member (403 from the access check) changes nothing', async () => {
    mocks.requireTasksAccess.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }))
    await expect((await route('[labelId].delete'))(event)).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.deleteLabel).not.toHaveBeenCalled()
    expect(mocks.publishTasksChanged).not.toHaveBeenCalled()
  })
})
