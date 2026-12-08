import { describe, expect, it } from 'vitest'
import {
  DUE_FILTERS,
  dueBucket,
  dueRange,
  dueTone,
  formatDueDate,
  groupTasksByDue,
  isDueFilter,
  sortByDue,
} from '~/lib/task-due'

const TODAY = '2026-12-30'
const open = (dueDate: string | null, extra: Record<string, unknown> = {}) => ({
  dueDate,
  status: 'todo',
  number: 1,
  ...extra,
})

describe('dueBucket', () => {
  it('places open tasks around today, across a year end', () => {
    expect(dueBucket(open('2026-12-29'), TODAY)).toBe('overdue')
    expect(dueBucket(open(TODAY), TODAY)).toBe('today')
    expect(dueBucket(open('2026-12-31'), TODAY)).toBe('next7')
    expect(dueBucket(open('2027-01-06'), TODAY)).toBe('next7')
    expect(dueBucket(open('2027-01-07'), TODAY)).toBe('later')
    expect(dueBucket(open(null), TODAY)).toBe('none')
  })

  it('never calls a Done task overdue', () => {
    expect(dueBucket(open('2026-12-01', { status: 'done' }), TODAY)).toBe('past')
    expect(dueBucket(open(TODAY, { status: 'done' }), TODAY)).toBe('today')
  })
})

describe('dueTone', () => {
  it('is overdue for open past tasks, today for today, otherwise null', () => {
    expect(dueTone(open('2026-12-01'), TODAY)).toBe('overdue')
    expect(dueTone(open('2026-12-01', { status: 'done' }), TODAY)).toBeNull()
    expect(dueTone(open(TODAY), TODAY)).toBe('today')
    expect(dueTone(open('2027-01-01'), TODAY)).toBeNull()
    expect(dueTone(open(null), TODAY)).toBeNull()
  })
})

describe('dueRange', () => {
  it('turns each filter into inclusive calendar bounds', () => {
    expect(dueRange('overdue', TODAY)).toEqual({ to: '2026-12-29', open: true })
    expect(dueRange('today', TODAY)).toEqual({ from: TODAY, to: TODAY })
    expect(dueRange('next7', TODAY)).toEqual({ from: '2026-12-31', to: '2027-01-06' })
    expect(dueRange('later', TODAY)).toEqual({ from: '2027-01-07' })
    expect(dueRange('none', TODAY)).toEqual({ none: true })
  })

  it('agrees with dueBucket for open tasks', () => {
    const days = ['2026-12-20', '2026-12-29', TODAY, '2026-12-31', '2027-01-06', '2027-01-07', '2027-03-01']
    for (const filter of DUE_FILTERS) {
      if (filter === 'none') continue
      const range = dueRange(filter, TODAY)
      for (const day of days) {
        const inRange = (!range.from || day >= range.from) && (!range.to || day <= range.to)
        expect(inRange, `${filter} ${day}`).toBe(dueBucket(open(day), TODAY) === filter)
      }
    }
  })
})

describe('isDueFilter', () => {
  it('accepts the filters only', () => {
    expect(isDueFilter('overdue')).toBe(true)
    expect(isDueFilter('past')).toBe(false)
    expect(isDueFilter('soon')).toBe(false)
  })
})

describe('groupTasksByDue', () => {
  it('orders groups, sorts by due date then number, and leaves empty groups out', () => {
    const tasks = [
      open(null, { number: 9 }),
      open('2027-02-01', { number: 1 }),
      open(TODAY, { number: 5 }),
      open('2026-12-28', { number: 3 }),
      open('2026-12-27', { number: 4 }),
      open('2026-12-28', { number: 2 }),
      open('2026-12-01', { number: 7, status: 'done' }),
    ]
    const groups = groupTasksByDue(tasks, TODAY)
    expect(groups.map((group) => [group.id, group.label])).toEqual([
      ['overdue', 'Overdue'],
      ['today', 'Today'],
      ['later', 'Later'],
      ['past', 'Earlier'],
      ['none', 'No due date'],
    ])
    expect(groups[0]!.tasks.map((task) => task.number)).toEqual([4, 2, 3])
  })
})

describe('sortByDue', () => {
  it('puts tasks without a due date last in both directions', () => {
    const tasks = [open(null, { number: 1 }), open('2027-01-02', { number: 2 }), open('2026-01-01', { number: 3 })]
    expect(sortByDue(tasks, 'asc').map((task) => task.number)).toEqual([3, 2, 1])
    expect(sortByDue(tasks, 'desc').map((task) => task.number)).toEqual([2, 3, 1])
  })
})

describe('formatDueDate', () => {
  it('leaves out the year of dates in the current year', () => {
    expect(formatDueDate('2026-12-09', TODAY)).toBe('9 Dec')
    expect(formatDueDate('2027-01-09', TODAY)).toBe('9 Jan 2027')
    expect(formatDueDate(null, TODAY)).toBe('')
  })
})
