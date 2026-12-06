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
