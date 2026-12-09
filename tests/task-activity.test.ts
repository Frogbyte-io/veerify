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

describe('diffTaskActivity dates', () => {
  it('reports a date change once, with both sides before and after', () => {
    const before = { ...base, startDate: '2026-03-01', dueDate: null }
    expect(diffTaskActivity(before, { ...before })).toEqual([])
    expect(diffTaskActivity(base, { ...base, startDate: null, dueDate: null })).toEqual([])
    expect(diffTaskActivity(before, { ...before, dueDate: '2026-03-04' })).toEqual([
      {
        kind: 'dates_changed',
        data: {
          from: { startDate: '2026-03-01', dueDate: null },
          to: { startDate: '2026-03-01', dueDate: '2026-03-04' },
        },
      },
    ])
  })

  it('describes set, single-sided and cleared dates without a timezone shift', async () => {
    const { describeTaskActivity, formatCalendarDate } = await import('~/lib/task-activity')
    const names = (id: string) => id
    const to = (startDate: string | null, dueDate: string | null) => ({
      kind: 'dates_changed' as const,
      data: { from: {}, to: { startDate, dueDate } },
    })
    expect(formatCalendarDate('2026-01-01')).toBe('1 Jan 2026')
    expect(formatCalendarDate('nope')).toBe('')
    expect(describeTaskActivity(to('2026-12-03', '2026-12-09'), names)).toBe('set the dates to 3 Dec 2026 – 9 Dec 2026')
    expect(describeTaskActivity(to('2026-12-03', '2026-12-03'), names)).toBe('set the dates to 3 Dec 2026')
    expect(describeTaskActivity(to(null, '2026-12-09'), names)).toBe('set the due date to 9 Dec 2026')
    expect(describeTaskActivity(to('2026-12-03', null), names)).toBe('set the start date to 3 Dec 2026')
    expect(describeTaskActivity(to(null, null), names)).toBe('cleared the dates')
    const change = (from: object, next: object) => ({ kind: 'dates_changed' as const, data: { from, to: next } })
    const both = { startDate: '2026-12-03', dueDate: '2026-12-09' }
    expect(describeTaskActivity(change(both, { ...both, dueDate: null }), names)).toBe('cleared the due date')
    expect(describeTaskActivity(change(both, { ...both, startDate: null }), names)).toBe('cleared the start date')
    expect(describeTaskActivity(change(both, { startDate: '2026-12-04', dueDate: null }), names)).toBe(
      'set the start date to 4 Dec 2026'
    )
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
    expect(describeTaskActivity({ kind: 'feedback_linked', data: { otherProject: true } }, names)).toBe(
      'linked a feedback post of another project'
    )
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

  it('describes a move between projects with what it dropped', async () => {
    const { describeTaskActivity } = await import('~/lib/task-activity')
    const names = (id: string) => ({ u1: 'Ann', u2: 'Bo' })[id] ?? id
    const base = { from: 'VEER-4', to: 'OPS-12', fromProjectId: 'p1', fromProject: 'Veerify', toProject: 'Ops' }
    expect(describeTaskActivity({ kind: 'moved_to_project', data: base }, names)).toBe(
      'moved it from Veerify (VEER-4) to Ops (OPS-12)'
    )
    expect(
      describeTaskActivity(
        {
          kind: 'moved_to_project',
          data: {
            ...base,
            droppedAssignees: ['u1', 'u2'],
            epicCleared: true,
            droppedFeedback: 2,
            droppedLabels: ['ui', 'Backend'],
          },
        },
        names
      )
    ).toBe(
      'moved it from Veerify (VEER-4) to Ops (OPS-12), unassigning Ann and Bo, removing the epic, unlinking 2 feedback posts and dropping the labels "ui" and "Backend"'
    )
    // Stored names win: removed people are no longer in the target's member list.
    expect(
      describeTaskActivity(
        { kind: 'moved_to_project', data: { ...base, droppedAssignees: ['u9'], droppedAssigneeNames: ['Cy'] } },
        () => 'someone'
      )
    ).toBe('moved it from Veerify (VEER-4) to Ops (OPS-12), unassigning Cy')
    expect(
      describeTaskActivity(
        {
          kind: 'moved_to_project',
          data: {
            ...base,
            droppedAssignees: ['u8', 'u9'],
            droppedAssigneeNames: ['Dee', 'Cy'],
            droppedFollowers: ['u7'],
            droppedFollowerNames: ['Eve'],
          },
        },
        () => 'someone'
      )
    ).toBe('moved it from Veerify (VEER-4) to Ops (OPS-12), unassigning Dee and Cy and removing Eve from its followers')
    expect(describeTaskActivity({ kind: 'moved_to_project', data: { ...base, epicCleared: true } }, names)).toBe(
      'moved it from Veerify (VEER-4) to Ops (OPS-12), removing the epic'
    )
  })

  it('describes a GitHub issue transfer, also without a known destination', async () => {
    const { describeTaskActivity } = await import('~/lib/task-activity')
    const names = (id: string) => id
    expect(
      describeTaskActivity({ kind: 'github_issue_transferred', data: { from: 'acme/web#1', to: 'acme/api#2' } }, names)
    ).toBe('moved the GitHub issue to acme/api#2')
    expect(
      describeTaskActivity({ kind: 'github_issue_transferred', data: { from: 'acme/web#1', broken: true } }, names)
    ).toBe('moved the GitHub issue to a repository this project is not connected to')
  })
})

describe('repeat rules in the activity log', () => {
  const base = { status: 'todo', type: 'task', priority: 'none', title: 'x', epicId: null, assigneeIds: [] }

  it('records a changed rule, and not an unchanged one', async () => {
    const { diffTaskActivity, describeTaskActivity } = await import('~/lib/task-activity')
    const rule = { freq: 'weekly', interval: 2, weekdays: [1], fromCompletion: false, monthDay: null }
    const entries = diffTaskActivity({ ...base, recurrence: null }, { ...base, recurrence: rule })
    expect(entries).toEqual([{ kind: 'recurrence_changed', data: { from: null, to: rule } }])
    expect(diffTaskActivity({ ...base, recurrence: rule }, { ...base, recurrence: { ...rule } })).toEqual([])
    expect(describeTaskActivity(entries[0]!, () => '')).toBe('set it to repeat every 2 weeks on Mon')
    expect(describeTaskActivity({ kind: 'recurrence_changed', data: { from: rule, to: null } }, () => '')).toBe(
      'stopped it repeating'
    )
    expect(describeTaskActivity({ kind: 'created', data: { from: 'VEER-3' } }, () => '')).toBe(
      'created it as the next occurrence of VEER-3'
    )
  })
})
