import { describe, expect, it } from 'vitest'
import {
  advance,
  columnForKey,
  createSortSession,
  goToRound,
  placeCard,
  placeCards,
  PRIORITY_COLUMNS,
  roundColumns,
  roundProgress,
  roundTaskIds,
  ruleSuggestion,
  SORT_UP_FOR_GRABS,
  sortBulkBody,
  sortChanges,
  sortReviewedIds,
  START_COLUMNS,
  stepSelection,
  undoLast,
  unsortedIds,
  whoColumns,
  whoKeys,
  SORT_NO_AREA,
  sortRoundsFor,
  type SortPerson,
  type SortTask,
} from '~/lib/task-sort-rounds'

const PEOPLE: SortPerson[] = [
  { userId: 'u-alex', name: 'Alex Berg' },
  { userId: 'u-anna', name: 'Anna Berg' },
  { userId: 'u-ursula', name: 'Ursula Zeta' },
]

function task(id: string, extra: Partial<SortTask> = {}): SortTask {
  return {
    id,
    key: `ACME-${id}`,
    title: `Task ${id}`,
    type: 'task',
    status: 'backlog',
    priority: 'none',
    dueDate: null,
    assignees: [],
    createdAt: '2026-12-10T10:00:00.000Z',
    ...extra,
  }
}

const ids = (columns: { id: string }[]) => columns.map((c) => c.id)

describe('columns and keys', () => {
  it('numbers priority 1–5 from Urgent to None', () => {
    expect(PRIORITY_COLUMNS.map((c) => [c.id, c.key])).toEqual([
      ['urgent', '1'],
      ['high', '2'],
      ['medium', '3'],
      ['low', '4'],
      ['none', '5'],
    ])
    expect(START_COLUMNS.map((c) => c.key)).toEqual(['N', 'X', 'L', 'W'])
  })

  it('gives people distinct initials, never U or Z', () => {
    const keys = whoKeys(PEOPLE)
    expect(keys.get('u-alex')).toBe('A')
    expect(keys.get('u-anna')).toBe('B') // A taken: the last name
    expect(keys.get('u-ursula')).toBe('R') // U and Z reserved: the next letters of the name
    const columns = whoColumns(PEOPLE)
    expect(columns.at(-1)).toMatchObject({ id: SORT_UP_FOR_GRABS, key: 'U' })
  })

  it('falls back to digits and then no key', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ userId: `u${i}`, name: 'Ab' }))
    const keys = [...whoKeys(many).values()]
    expect(keys.slice(0, 2)).toEqual(['A', 'B'])
    expect(keys.slice(2, 11)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    expect(keys[11]).toBeNull()
  })

  it('finds a column by key in any case', () => {
    expect(columnForKey(START_COLUMNS, 'x')?.id).toBe('next')
    expect(columnForKey(START_COLUMNS, 'ArrowDown')).toBeNull()
    expect(columnForKey(roundColumns('who', PEOPLE), 'u')?.id).toBe(SORT_UP_FOR_GRABS)
  })
})

describe('session', () => {
  const columns = (round: 'priority' | 'start' | 'who') => ids(roundColumns(round, PEOPLE))

  it('places cards, selects the next and undoes', () => {
    let s = createSortSession(['1', '2', '3'])
    expect(s.selected).toBe('1')
    s = placeCard(s, '1', 'high', columns('priority'))
    expect(s.decisions.priority).toEqual({ '1': 'high' })
    expect(s.selected).toBe('2')
    expect(roundProgress(s, 'priority')).toEqual({ sorted: 1, total: 3 })
    s = placeCard(s, '1', 'low', columns('priority'))
    s = undoLast(s)
    expect(s.decisions.priority['1']).toBe('high')
    s = undoLast(s)
    expect(s.decisions.priority['1']).toBeUndefined()
    expect(s.selected).toBe('1')
  })

  it('ignores unknown columns and cards', () => {
    const s = createSortSession(['1'])
    expect(placeCard(s, '1', 'now', columns('priority'))).toBe(s)
    expect(placeCard(s, '9', 'high', columns('priority'))).toBe(s)
  })

  it('drops Won’t do and Later from Who, ordered by priority', () => {
    let s = createSortSession(['1', '2', '3', '4'])
    s = placeCards(
      s,
      [
        { taskId: '1', columnId: 'low' },
        { taskId: '2', columnId: 'urgent' },
        { taskId: '3', columnId: 'medium' },
      ],
      columns('priority')
    )
    s = advance(s)
    expect(roundTaskIds(s)).toEqual(['2', '3', '1', '4'])
    s = placeCard(s, '1', 'wontdo', columns('start'))
    s = placeCard(s, '3', 'later', columns('start'))
    expect(roundTaskIds(s, 'who')).toEqual(['2', '4'])
    // The Start round keeps showing them in their columns.
    expect(roundTaskIds(s)).toEqual(['2', '3', '1', '4'])
    s = advance(s)
    expect(unsortedIds(s)).toEqual(['2', '4'])
    expect(advance(s).finished).toBe(true)
  })

  it('undo goes back to the round of the drop', () => {
    let s = createSortSession(['1'])
    s = placeCard(s, '1', 'high', columns('priority'))
    s = goToRound(s, 2)
    s = undoLast(s)
    expect(s.round).toBe(0)
  })

  it('steps the selection through unsorted cards, wrapping', () => {
    let s = createSortSession(['1', '2', '3'])
    s = stepSelection(s, -1)
    expect(s.selected).toBe('3')
    s = stepSelection(s, 1)
    expect(s.selected).toBe('1')
  })
})

describe('sortChanges', () => {
  it('lists only real changes, Now before Next, and builds the bulk body', () => {
    const tasks = [
      task('1'),
      task('2', { status: 'todo', priority: 'high' }),
      task('3', { assignees: [{ id: 'u-anna', name: 'Anna Berg' }] }),
      task('4', { status: 'in_progress' }),
    ]
    let s = createSortSession(['1', '2', '3', '4'])
    const cols = (round: 'priority' | 'start' | 'who') => ids(roundColumns(round, PEOPLE))
    s = placeCards(
      s,
      [
        { taskId: '1', columnId: 'medium' },
        { taskId: '2', columnId: 'high' },
        { taskId: '3', columnId: 'urgent' },
      ],
      cols('priority')
    )
    s = advance(s)
    s = placeCards(
      s,
      [
        { taskId: '1', columnId: 'next' },
        { taskId: '2', columnId: 'later' },
        { taskId: '3', columnId: 'now' },
        { taskId: '4', columnId: 'later' },
      ],
      cols('start')
    )
    s = advance(s)
    s = placeCards(
      s,
      [
        { taskId: '1', columnId: 'u-alex' },
        { taskId: '3', columnId: SORT_UP_FOR_GRABS },
      ],
      cols('who')
    )
    const changes = sortChanges(s, tasks, PEOPLE)
    expect(changes.map((c) => [c.taskId, c.patch, c.parts])).toEqual([
      [
        '3',
        { priority: 'urgent', status: 'todo', assigneeIds: [] },
        ['priority Urgent', 'To do (now)', 'up for grabs'],
      ],
      [
        '1',
        { priority: 'medium', status: 'todo', assigneeIds: ['u-alex'] },
        ['priority Medium', 'To do (next)', 'assign Alex Berg'],
      ],
      ['2', { status: 'backlog' }, ['to Backlog (later)']],
    ])
    expect(sortBulkBody('p1', changes).items[0]).toEqual({
      projectId: 'p1',
      taskId: '3',
      patch: { priority: 'urgent', status: 'todo', assigneeIds: [] },
    })
  })

  it('lists placed tasks that change nothing as reviewed, never unsorted or changed ones', () => {
    const cols = (round: 'priority' | 'start' | 'who') => ids(roundColumns(round, PEOPLE))
    const tasks = [task('1'), task('2'), task('3'), task('4')]
    let s = createSortSession(tasks.map((t) => t.id))
    s = placeCards(
      s,
      [
        { taskId: '1', columnId: 'none' },
        { taskId: '2', columnId: 'high' },
      ],
      cols('priority')
    )
    s = advance(s)
    s = placeCards(s, [{ taskId: '3', columnId: 'later' }], cols('start'))
    const changes = sortChanges(s, tasks, PEOPLE)
    expect(changes.map((c) => c.taskId)).toEqual(['2'])
    // 1: None on a task without a priority; 3: Later keeps Backlog; 4: never placed, stays new.
    expect(sortReviewedIds(s, tasks, changes)).toEqual(['1', '3'])
  })

  it('closes Won’t do as done and ignores Who for it', () => {
    let s = createSortSession(['1'])
    s = goToRound(s, 1)
    s = placeCard(s, '1', 'wontdo', ['now', 'next', 'later', 'wontdo'])
    s = { ...s, decisions: { ...s.decisions, who: { '1': 'u-alex' } } }
    expect(sortChanges(s, [task('1')], PEOPLE)).toEqual([
      expect.objectContaining({ patch: { status: 'done' }, parts: ['close as won’t do'] }),
    ])
  })
})

describe('ruleSuggestion', () => {
  const today = '2026-12-12'
  it('suggests a priority from words, type and due date', () => {
    expect(ruleSuggestion('priority', task('1', { title: 'Fix security hole in login' }), { today }).column).toBe(
      'urgent'
    )
    expect(ruleSuggestion('priority', task('1', { type: 'bug' }), { today }).column).toBe('high')
    expect(ruleSuggestion('priority', task('1', { title: 'App crashes on start' }), { today }).column).toBe('high')
    expect(ruleSuggestion('priority', task('1', { dueDate: '2026-12-15' }), { today })).toEqual({
      column: 'high',
      reason: 'Due soon',
    })
    expect(ruleSuggestion('priority', task('1', { dueDate: '2027-01-05' }), { today }).column).toBe('medium')
    expect(ruleSuggestion('priority', task('1', { type: 'story' }), { today }).column).toBe('medium')
    expect(ruleSuggestion('priority', task('1'), { today }).column).toBe('low')
    expect(ruleSuggestion('priority', task('1', { dueDate: '2026-11-01' }), { today })).toEqual({
      column: 'high',
      reason: 'Overdue',
    })
    // A priority set already is kept.
    expect(ruleSuggestion('priority', task('1', { priority: 'urgent', type: 'bug' }), { today })).toEqual({
      column: 'urgent',
      reason: 'Already set',
    })
  })

  it('suggests a start from the chosen priority', () => {
    expect(ruleSuggestion('start', task('1'), { today, priority: 'urgent' }).column).toBe('now')
    expect(ruleSuggestion('start', task('1'), { today, priority: 'medium' }).column).toBe('next')
    expect(ruleSuggestion('start', task('1'), { today, priority: 'low' }).column).toBe('later')
    expect(ruleSuggestion('start', task('1'), { today }).column).toBe('next')
  })

  it('keeps the person already assigned', () => {
    const assigned = task('1', { assignees: [{ id: 'u-anna', name: 'Anna Berg' }] })
    expect(ruleSuggestion('who', assigned, { today, people: PEOPLE })).toEqual({
      column: 'u-anna',
      reason: 'Already assigned',
    })
  })

  it('suggests who worked on the epic, then the type, else up for grabs', () => {
    const owners = { byEpic: { e1: 'u-anna' }, byType: { bug: 'u-alex' } }
    const epicTask = task('1', { epic: { id: 'e1', title: 'Board revision' } })
    expect(ruleSuggestion('who', epicTask, { today, owners, people: PEOPLE })).toEqual({
      column: 'u-anna',
      reason: 'Works on Board revision',
    })
    expect(ruleSuggestion('who', task('2', { type: 'bug' }), { today, owners, people: PEOPLE })).toEqual({
      column: 'u-alex',
      reason: 'Did similar bugs',
    })
    // Someone who is no longer in the project is never suggested.
    expect(
      ruleSuggestion('who', task('2', { type: 'bug' }), {
        today,
        owners: { byEpic: {}, byType: { bug: 'u-gone' } },
        people: PEOPLE,
      }).column
    ).toBe(SORT_UP_FOR_GRABS)
  })
})

describe('the Where round (projects with areas, #287)', () => {
  const AREAS = [
    { id: 'a-hw', name: 'Hardware' },
    { id: 'a-fw', name: 'Firmware' },
  ]

  it('is a fourth round only with areas, with a column per area and No area', () => {
    expect(createSortSession(['1']).rounds).toEqual(['priority', 'start', 'who'])
    const session = createSortSession(['1'], sortRoundsFor(true))
    expect(session.rounds).toEqual(['priority', 'start', 'who', 'where'])
    expect(roundColumns('where', [], AREAS).map((c) => [c.id, c.key])).toEqual([
      ['a-hw', '1'],
      ['a-fw', '2'],
      [SORT_NO_AREA, '0'],
    ])
    expect(advance(goToRound(session, 2)).round).toBe(3)
    expect(advance(goToRound(session, 3)).finished).toBe(true)
  })

  it('leaves out Won’t do, sets an area only when it changes, and clears only an own area', () => {
    const tasks = [
      task('1'),
      task('2', { areaId: 'a-hw', area: { id: 'a-hw', name: 'Hardware' } }),
      task('3', { area: { id: 'a-fw', name: 'Firmware' } }),
      task('4'),
    ]
    let session = createSortSession(
      tasks.map((t) => t.id),
      sortRoundsFor(true)
    )
    session = goToRound(session, 1)
    session = placeCard(
      session,
      '4',
      'wontdo',
      START_COLUMNS.map((c) => c.id)
    )
    session = goToRound(session, 3)
    expect(roundTaskIds(session)).toEqual(['1', '2', '3'])
    const columns = roundColumns('where', [], AREAS).map((c) => c.id)
    session = placeCards(
      session,
      [
        { taskId: '1', columnId: 'a-fw' },
        { taskId: '2', columnId: SORT_NO_AREA },
        { taskId: '3', columnId: 'a-fw' },
      ],
      columns
    )
    const changes = sortChanges(session, tasks, [], AREAS)
    expect(changes.find((c) => c.taskId === '1')).toMatchObject({ patch: { areaId: 'a-fw' }, parts: ['area Firmware'] })
    expect(changes.find((c) => c.taskId === '2')).toMatchObject({ patch: { areaId: null }, parts: ['no own area'] })
    // Already its area (from its epic): nothing to change, but it counts as sorted.
    expect(changes.some((c) => c.taskId === '3')).toBe(false)
    expect(sortReviewedIds(session, tasks, changes)).toContain('3')
  })

  it('suggests the area a task has, else one its text names, else No area', () => {
    const ctx = { today: '2026-12-12', areas: AREAS }
    expect(ruleSuggestion('where', task('1', { area: { id: 'a-hw', name: 'Hardware' } }), ctx).column).toBe('a-hw')
    expect(ruleSuggestion('where', task('2', { title: 'Update the firmware build' }), ctx)).toEqual({
      column: 'a-fw',
      reason: 'Mentions Firmware',
    })
    expect(ruleSuggestion('where', task('3', { title: 'Hardwarestore visit' }), ctx).column).toBe(SORT_NO_AREA)
  })
})
