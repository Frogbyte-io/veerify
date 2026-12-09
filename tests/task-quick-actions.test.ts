import { describe, expect, it } from 'vitest'
import {
  addDays,
  bulkItem,
  bulkOutcome,
  changeMessage,
  doneToggleStatus,
  dueQuickPicks,
  effectiveUndoItems,
  optimisticTask,
  pruneSelection,
  singleProjectId,
  taskShortcut,
  toggleSelected,
  undoDeleteItems,
  undoUpdateItems,
  chunkItems,
  TASK_BULK_MAX,
  UNKNOWN_OUTCOME,
  type QuickTask,
} from '../lib/task-quick-actions'

const task = (over: Partial<QuickTask> = {}): QuickTask => ({
  id: 't1',
  key: 'VEER-1',
  projectId: 'p1',
  status: 'in_progress',
  priority: 'none',
  position: 2048,
  dueDate: null,
  ...over,
})

describe('task quick actions', () => {
  it('the Done checkbox sets Done, and reopens a Done task in Todo', () => {
    expect(doneToggleStatus({ status: 'review' })).toBe('done')
    expect(doneToggleStatus({ status: 'backlog' })).toBe('done')
    expect(doneToggleStatus({ status: 'done' })).toBe('todo')
  })

  it('bulk items name the task’s own space, personal for personal tasks', () => {
    expect(bulkItem(task())).toEqual({ projectId: 'p1', taskId: 't1' })
    expect(bulkItem(task({ projectId: null }))).toEqual({ projectId: 'personal', taskId: 't1' })
  })

  it('optimistic tasks take the patch; a new status goes to the end with completedAt set or cleared', () => {
    const now = new Date('2026-12-08T10:00:00Z')
    const done = optimisticTask(task(), { status: 'done' }, now)
    expect(done).toMatchObject({ status: 'done', completedAt: now.toISOString(), position: Number.MAX_SAFE_INTEGER })
    expect(optimisticTask(task({ status: 'done', completedAt: 'x' }), { status: 'todo' })).toMatchObject({
      status: 'todo',
      completedAt: null,
    })
    // Same status: stays where it is.
    expect(optimisticTask(task(), { status: 'in_progress', priority: 'high' })).toMatchObject({
      position: 2048,
      priority: 'high',
    })
    expect(optimisticTask(task({ dueDate: '2026-12-01' }), { dueDate: null }).dueDate).toBeNull()
  })

  it('undo of a status change restores status and position, only while the task is as the change left it', () => {
    const stamps = new Map([
      ['t1', '2026-12-08T10:00:00.000Z'],
      ['t2', '2026-12-08T10:00:00.001Z'],
    ])
    const items = undoUpdateItems(
      [task(), task({ id: 't2', status: 'done', position: 10 })],
      { status: 'done' },
      stamps
    )
    expect(items).toEqual([
      {
        projectId: 'p1',
        taskId: 't1',
        patch: { status: 'in_progress', position: 2048 },
        expectUpdatedAt: '2026-12-08T10:00:00.000Z',
      },
      { projectId: 'p1', taskId: 't2', patch: {}, expectUpdatedAt: '2026-12-08T10:00:00.001Z' },
    ])
    // The task that was already Done has nothing to undo.
    expect(effectiveUndoItems(items!).map((item) => item.taskId)).toEqual(['t1'])
  })

  it('undo of priority and due date puts back the old values; assignee changes have no undo', () => {
    expect(
      undoUpdateItems(
        [task({ priority: 'low', dueDate: '2026-12-24' })],
        { priority: 'high', dueDate: null },
        new Map()
      )
    ).toEqual([{ projectId: 'p1', taskId: 't1', patch: { priority: 'low', dueDate: '2026-12-24' } }])
    expect(undoUpdateItems([task()], { assigneeIds: ['u1'] }, new Map())).toBeNull()
  })

  it('undo of a delete restores each task only while it is as the delete left it', () => {
    expect(undoDeleteItems([task(), task({ id: 't2', projectId: null })], new Map([['t1', 'x']]))).toEqual([
      { projectId: 'p1', taskId: 't1', expectUpdatedAt: 'x' },
      { projectId: 'personal', taskId: 't2' },
    ])
  })

  it('splits large selections into requests the server accepts', () => {
    const items = Array.from({ length: 205 }, (_, n) => n)
    expect(chunkItems(items).map((chunk) => chunk.length)).toEqual([TASK_BULK_MAX, TASK_BULK_MAX, 5])
    expect(chunkItems([])).toEqual([])
  })

  it('bulk outcomes count a server error or an unanswered item as unknown, not refused', () => {
    const outcome = bulkOutcome([
      { projectId: 'p1', taskId: 't1', ok: false, error: { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Oops' } },
      {
        projectId: 'p1',
        taskId: 't2',
        ok: false,
        error: { statusCode: 0, code: UNKNOWN_OUTCOME, message: 'No answer' },
      },
      { projectId: 'p1', taskId: 't3', ok: false, error: { statusCode: 409, code: 'CONFLICT', message: 'Changed' } },
    ])
    expect(outcome.unknown).toEqual(['t1', 't2'])
    expect(outcome.failed.map((item) => item.taskId)).toEqual(['t3'])
    expect(outcome.message).toBe('1 task was not changed: Changed')
  })

  it('bulk outcomes split changed and refused tasks and name the first error', () => {
    const outcome = bulkOutcome([
      { projectId: 'p1', taskId: 't1', ok: true, task: { id: 't1' } },
      { projectId: 'p2', taskId: 't2', ok: false, error: { statusCode: 403, code: 'FORBIDDEN', message: 'No access' } },
      { projectId: 'p2', taskId: 't3', ok: false, error: { statusCode: 404, code: 'NOT_FOUND', message: 'Gone' } },
    ])
    expect(outcome.ok.map((item) => item.taskId)).toEqual(['t1'])
    expect(outcome.failed.map((item) => item.statusCode)).toEqual([403, 404])
    expect(outcome.message).toBe('2 tasks were not changed: No access')
    expect(bulkOutcome([]).message).toBe('')
  })

  it('toast messages', () => {
    expect(changeMessage('update', [task()], { status: 'done' })).toBe('VEER-1 marked done')
    expect(changeMessage('update', [task({ recurrence: { freq: 'daily' } })], { status: 'done' })).toBe(
      'VEER-1 marked done. Next occurrence created'
    )
    expect(changeMessage('update', [task(), task({ id: 't2' })], { status: 'review' })).toBe('2 tasks moved to Review')
    expect(changeMessage('delete', [task()])).toBe('VEER-1 deleted')
    expect(changeMessage('update', [task()], { priority: 'urgent' })).toBe('VEER-1: priority Urgent')
    expect(changeMessage('update', [task()], { dueDate: null })).toBe('VEER-1: due date cleared')
  })

  it('selection toggles and drops tasks no longer shown; one project or none', () => {
    expect(toggleSelected(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleSelected(['a', 'b'], 'a')).toEqual(['b'])
    expect(pruneSelection(['a', 'b', 'c'], [{ id: 'c' }, { id: 'a' }])).toEqual(['a', 'c'])
    expect(singleProjectId([task(), task({ id: 't2' })])).toBe('p1')
    expect(singleProjectId([task(), task({ projectId: 'p2' })])).toBeNull()
    expect(singleProjectId([task({ projectId: null })])).toBeNull()
    expect(singleProjectId([])).toBeNull()
  })

  it('due quick picks: today, tomorrow, next Monday', () => {
    // 2026-12-08 is a Tuesday.
    expect(dueQuickPicks('2026-12-08').map((pick) => pick.value)).toEqual(['2026-12-08', '2026-12-09', '2026-12-14'])
    // On a Monday, next week is the Monday after.
    expect(dueQuickPicks('2026-12-14')[2]!.value).toBe('2026-12-21')
    // Sunday: tomorrow is already next week's Monday.
    expect(dueQuickPicks('2026-12-13')[2]!.value).toBe('2026-12-14')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('X, D and Esc without modifiers outside fields; nothing else', () => {
    const div = { tagName: 'DIV' } as unknown as EventTarget
    const input = { tagName: 'INPUT' } as unknown as EventTarget
    expect(taskShortcut({ key: 'x', target: div })).toBe('select')
    expect(taskShortcut({ key: 'D', target: div })).toBe('done')
    expect(taskShortcut({ key: 'Escape', target: div })).toBe('clear')
    expect(taskShortcut({ key: 'x', target: input })).toBeNull()
    expect(taskShortcut({ key: 'd', metaKey: true, target: div })).toBeNull()
    expect(taskShortcut({ key: 'd', altKey: true, target: div })).toBeNull()
    expect(taskShortcut({ key: 'n', target: div })).toBeNull()
    expect(taskShortcut({ key: 'x', defaultPrevented: true, target: div })).toBeNull()
  })
})
