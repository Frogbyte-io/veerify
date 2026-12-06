import { describe, expect, it } from 'vitest'
import { diffTaskActivity, type TaskSnapshot } from '~/lib/task-activity'

const base: TaskSnapshot = {
  status: 'todo',
  type: 'task',
  priority: 'none',
  title: 'a',
  epicId: null,
  assigneeIds: ['u1', 'u2'],
}

describe('diffTaskActivity', () => {
  it('returns nothing for identical snapshots and reordered assignees', () => {
    expect(diffTaskActivity(base, { ...base })).toEqual([])
    expect(diffTaskActivity(base, { ...base, assigneeIds: ['u2', 'u1'] })).toEqual([])
  })

  it('reports a title change', () => {
    expect(diffTaskActivity(base, { ...base, title: 'b' })).toEqual([
      { kind: 'title_changed', data: { from: 'a', to: 'b' } },
    ])
  })

  it('reports assignee additions and removals', () => {
    expect(diffTaskActivity({ ...base, assigneeIds: ['u1'] }, { ...base, assigneeIds: ['u2'] })).toEqual([
      { kind: 'assignees_changed', data: { added: ['u2'], removed: ['u1'] } },
    ])
  })

  it('lists several changes in a fixed order', () => {
    const after = { ...base, status: 'done', type: 'bug', priority: 'high', epicId: 'e1', title: 'b' }
    expect(diffTaskActivity(base, after).map((entry) => entry.kind)).toEqual([
      'title_changed',
      'status_changed',
      'type_changed',
      'priority_changed',
      'epic_changed',
    ])
    expect(diffTaskActivity(base, after)[4]).toEqual({ kind: 'epic_changed', data: { from: null, to: 'e1' } })
  })
})

describe('describeTaskActivity', () => {
  it('writes one short sentence per kind', async () => {
    const { describeTaskActivity } = await import('~/lib/task-activity')
    const names = (id: string) => ({ u2: 'Ann' })[id] || 'someone'
    expect(describeTaskActivity({ kind: 'created', data: {} }, names)).toBe('created the task')
    expect(describeTaskActivity({ kind: 'status_changed', data: { from: 'todo', to: 'done' } }, names)).toBe(
      'moved it from Todo to Done'
    )
    expect(describeTaskActivity({ kind: 'priority_changed', data: { from: 'none', to: 'high' } }, names)).toBe(
      'changed priority to High'
    )
    expect(describeTaskActivity({ kind: 'assignees_changed', data: { added: ['u2'], removed: ['u3'] } }, names)).toBe(
      'assigned Ann and unassigned someone'
    )
    expect(describeTaskActivity({ kind: 'type_changed', data: { from: 'task', to: 'bug' } }, names)).toBe(
      'changed type to Bug'
    )
    expect(describeTaskActivity({ kind: 'title_changed', data: { from: 'a', to: 'b' } }, names)).toBe(
      'renamed it to "b"'
    )
    expect(describeTaskActivity({ kind: 'epic_changed', data: { from: 'e1', to: null } }, names)).toBe(
      'removed the epic'
    )
    expect(describeTaskActivity({ kind: 'feedback_linked', data: { title: 'Dark mode' } }, names)).toBe(
      'linked feedback "Dark mode"'
    )
    expect(describeTaskActivity({ kind: 'feedback_unlinked', data: { title: 'Dark mode' } }, names)).toBe(
      'unlinked feedback "Dark mode"'
    )
    expect(describeTaskActivity({ kind: 'comment_deleted', data: {} }, names)).toBe('deleted a comment')
  })
})

describe('describeTaskActivity moves', () => {
  it('describes moves between personal tasks and projects', async () => {
    const { describeTaskActivity } = await import('~/lib/task-activity')
    const names = (id: string) => id
    expect(describeTaskActivity({ kind: 'moved_to_project', data: { from: 'ME-1', to: 'VEER-40' } }, names)).toBe(
      'moved it to VEER-40'
    )
    expect(describeTaskActivity({ kind: 'moved_to_personal', data: { from: 'VEER-40', to: 'ME-3' } }, names)).toBe(
      'moved it to personal tasks as ME-3'
    )
  })
})
