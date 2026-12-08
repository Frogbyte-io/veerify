import { describe, expect, it } from 'vitest'
import {
  groupBoardColumns,
  isQuickCreateKey,
  finishFieldSave,
  mergeTaskDrafts,
  planFieldSave,
  reconcileDraftField,
  moveAnchors,
  parseTaskFilters,
  sortTasks,
  taskFiltersToQuery,
  taskListParams,
} from '~/lib/tasks-view'

const DEFAULTS = { view: 'board', assignee: '', type: '', priority: '', epic: '' }

describe('parseTaskFilters', () => {
  it('falls back to the defaults', () => {
    expect(parseTaskFilters({})).toEqual(DEFAULTS)
  })

  it('reads valid values', () => {
    const query = { view: 'list', assignee: 'me', type: 'bug', priority: 'high', epic: 'none' }
    expect(parseTaskFilters(query)).toEqual(query)
  })

  it('drops unknown or non-string values', () => {
    expect(parseTaskFilters({ type: 'epic', priority: ['high'], view: 'grid', assignee: '' })).toEqual(DEFAULTS)
  })
})

describe('taskFiltersToQuery', () => {
  it('omits defaults', () => {
    expect(taskFiltersToQuery(parseTaskFilters({}))).toEqual({})
    expect(taskFiltersToQuery(parseTaskFilters({ view: 'list', assignee: 'me' }))).toEqual({
      view: 'list',
      assignee: 'me',
    })
  })
})

describe('taskListParams', () => {
  it('asks for the board slice only on the board', () => {
    expect(taskListParams(parseTaskFilters({ priority: 'low' }))).toEqual({ priority: 'low', board: '1' })
    expect(taskListParams(parseTaskFilters({ view: 'list', assignee: 'none' }))).toEqual({ assignee: 'none' })
  })
})

describe('groupBoardColumns', () => {
  it('returns every status, each sorted by position', () => {
    const columns = groupBoardColumns([
      { id: 'b', status: 'todo' as const, position: 2048 },
      { id: 'a', status: 'todo' as const, position: 1024 },
      { id: 'c', status: 'done' as const, position: 1 },
    ])
    expect(Object.keys(columns)).toEqual(['backlog', 'todo', 'in_progress', 'review', 'done'])
    expect(columns.todo.map((task) => task.id)).toEqual(['a', 'b'])
    expect(columns.backlog).toEqual([])
  })
})

describe('moveAnchors', () => {
  it('anchors below the card above', () => {
    expect(moveAnchors([{ id: 'a' }, { id: 'm' }, { id: 'b' }], 1)).toEqual({ beforeId: 'a', afterId: null })
  })

  it('anchors above the card below at the top of a column', () => {
    expect(moveAnchors([{ id: 'm' }, { id: 'b' }], 0)).toEqual({ beforeId: null, afterId: 'b' })
  })

  it('sends no anchor into an empty column', () => {
    expect(moveAnchors([{ id: 'm' }], 0)).toEqual({ beforeId: null, afterId: null })
  })
})

describe('sortTasks', () => {
  const tasks = [
    { number: 1, title: 'b', type: 'task', status: 'done', priority: 'urgent', updatedAt: '2026-01-02' },
    { number: 3, title: 'a', type: 'bug', status: 'backlog', priority: 'none', updatedAt: '2026-01-03' },
    { number: 2, title: 'c', type: 'story', status: 'todo', priority: 'low', updatedAt: '2026-01-01' },
  ] as const

  it('orders priorities from none to urgent', () => {
    expect(sortTasks([...tasks], 'priority', 'asc').map((task) => task.priority)).toEqual(['none', 'low', 'urgent'])
  })

  it('orders keys by number, descending', () => {
    expect(sortTasks([...tasks], 'key', 'desc').map((task) => task.number)).toEqual([3, 2, 1])
  })

  it('orders statuses by the board order and does not mutate its input', () => {
    const input = [...tasks]
    expect(sortTasks(input, 'status', 'asc').map((task) => task.status)).toEqual(['backlog', 'todo', 'done'])
    expect(input.map((task) => task.number)).toEqual([1, 3, 2])
  })
})

describe('isQuickCreateKey', () => {
  const body = { tagName: 'BODY', isContentEditable: false, closest: () => null } as unknown as EventTarget

  it('opens on n, and on N with Caps Lock', () => {
    expect(isQuickCreateKey({ key: 'n', target: body })).toBe(true)
    expect(isQuickCreateKey({ key: 'N', target: body })).toBe(true)
  })

  it('ignores modifiers, other keys and handled events', () => {
    expect(isQuickCreateKey({ key: 'n', ctrlKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', metaKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', altKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'N', shiftKey: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'n', defaultPrevented: true, target: body })).toBe(false)
    expect(isQuickCreateKey({ key: 'm', target: body })).toBe(false)
  })

  it('never fires while typing', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isQuickCreateKey({ key: 'n', target: { tagName } as unknown as EventTarget })).toBe(false)
    }
    const editable = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget
    expect(isQuickCreateKey({ key: 'n', target: editable })).toBe(false)
  })
})

describe('mergeTaskDrafts', () => {
  const previous = { title: 'Old title', description: 'Old body' }

  it('takes the saved values for fields the user has not changed', () => {
    const next = { title: 'New title', description: 'New body' }
    expect(mergeTaskDrafts({ ...previous }, previous, next)).toEqual(next)
  })

  it('keeps what the user typed while a save or refetch was in flight', () => {
    const draft = { title: 'Old title', description: 'Typed meanwhile' }
    expect(mergeTaskDrafts(draft, previous, { title: 'Saved title', description: 'Old body' })).toEqual({
      title: 'Saved title',
      description: 'Typed meanwhile',
    })
  })
})

describe('field saves', () => {
  const idle = { sending: null, queued: null }

  it('sends a changed draft and skips an unchanged one', () => {
    expect(planFieldSave(idle, 'B', 'A')).toEqual({ state: { sending: 'B', queued: null }, send: 'B' })
    expect(planFieldSave(idle, 'A', 'A')).toEqual({ state: idle, send: null })
  })

  it('queues a change back to the stored value while another value is in flight (A to B to A)', () => {
    const inFlight = { sending: 'B', queued: null }
    const planned = planFieldSave(inFlight, 'A', 'A')
    expect(planned).toEqual({ state: { sending: 'B', queued: 'A' }, send: null })
    expect(finishFieldSave(planned.state)).toEqual({ state: { sending: 'A', queued: null }, send: 'A' })
  })

  it('compares with the newest intended value, not the stored one', () => {
    expect(planFieldSave({ sending: 'B', queued: null }, 'B', 'A')).toEqual({
      state: { sending: 'B', queued: null },
      send: null,
    })
    expect(planFieldSave({ sending: 'B', queued: 'C' }, 'C', 'A').send).toBeNull()
  })

  it('goes idle when nothing is queued', () => {
    expect(finishFieldSave({ sending: 'B', queued: null })).toEqual({ state: idle, send: null })
  })

  it('only overwrites a draft that still holds the value the request sent', () => {
    expect(reconcileDraftField('B', 'B', 'B saved')).toBe('B saved')
    expect(reconcileDraftField('typed after', 'B', 'B saved')).toBe('typed after')
  })
})

describe('epic filter', () => {
  it('keeps an epic id or none in the URL and the API params', () => {
    const filters = parseTaskFilters({ epic: 'e1' })
    expect(filters.epic).toBe('e1')
    expect(taskFiltersToQuery(filters)).toEqual({ epic: 'e1' })
    expect(taskListParams(filters)).toEqual({ epic: 'e1', board: '1' })
    expect(taskListParams(parseTaskFilters({ view: 'list', epic: 'none' }))).toEqual({ epic: 'none' })
    expect(parseTaskFilters({ epic: ['e1'] }).epic).toBe('')
  })
})
