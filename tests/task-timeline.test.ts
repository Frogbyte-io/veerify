import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  barSpan,
  dayDelta,
  dayFromOffset,
  diffDays,
  dragDates,
  dropDates,
  groupTimeline,
  mondayOf,
  rangeLabel,
  shiftAnchor,
  taskSpan,
  timelineRange,
  todayInZone,
  type TimelineTask,
} from '~/lib/task-timeline'

function makeTask(key: string, startDate: string | null, dueDate: string | null, extra: Partial<TimelineTask> = {}) {
  return { id: key, key, title: key, projectId: 'p1', epic: null, assignees: [], startDate, dueDate, ...extra }
}

describe('calendar arithmetic', () => {
  it('adds days across month ends, year ends and the leap day', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01')
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('counts days across a daylight-saving change as whole days', () => {
    expect(diffDays('2026-03-28', '2026-03-30')).toBe(2)
    expect(diffDays('2026-10-24', '2026-10-26')).toBe(2)
    expect(diffDays('2026-03-30', '2026-03-28')).toBe(-2)
    expect(diffDays('2024-02-01', '2024-03-01')).toBe(29)
  })

  it('finds the Monday of a week, Sunday belonging to the week before', () => {
    expect(mondayOf('2026-12-07')).toBe('2026-12-07') // Monday
    expect(mondayOf('2026-12-13')).toBe('2026-12-07') // Sunday
    expect(mondayOf('2027-01-01')).toBe('2026-12-28') // Friday
  })

  it('adds months, clamping to the month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15')
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15')
  })

  it('reads today in a timezone west of UTC as the local calendar day', () => {
    // 03:30 UTC on 7 Dec is still 6 Dec in New York and Los Angeles, already 7 Dec in Berlin.
    const now = new Date('2026-12-07T03:30:00Z')
    expect(todayInZone('America/New_York', now)).toBe('2026-12-06')
    expect(todayInZone('America/Los_Angeles', now)).toBe('2026-12-06')
    expect(todayInZone('Europe/Berlin', now)).toBe('2026-12-07')
    expect(todayInZone('UTC', now)).toBe('2026-12-07')
  })
})

describe('timelineRange', () => {
  it('shows two weeks from the Monday of the anchor week', () => {
    const range = timelineRange('week', '2026-12-10')
    expect(range.start).toBe('2026-12-07')
    expect(range.end).toBe('2026-12-20')
    expect(range.days).toHaveLength(14)
  })

  it('shows six weeks from the Monday on or before the 1st of the month', () => {
    const range = timelineRange('month', '2026-02-17')
    expect(range.start).toBe('2026-01-26')
    expect(range.days).toHaveLength(42)
    expect(range.end).toBe('2026-03-08')
    expect(range.days).toContain('2026-02-28')
  })

  it('handles a leap February and a month starting on a Monday', () => {
    expect(timelineRange('month', '2024-02-29').start).toBe('2024-01-29')
    expect(timelineRange('month', '2027-02-10').start).toBe('2027-02-01')
  })

  it('moves a week or a calendar month at a time', () => {
    expect(shiftAnchor('week', '2026-12-31', 1)).toBe('2027-01-07')
    expect(shiftAnchor('week', '2026-12-31', -1)).toBe('2026-12-24')
    expect(shiftAnchor('month', '2026-01-31', 1)).toBe('2026-02-01')
    expect(shiftAnchor('month', '2026-01-31', -1)).toBe('2025-12-01')
  })

  it('labels the range', () => {
    expect(rangeLabel(timelineRange('week', '2026-12-10'), '2026-12-10')).toBe('7 – 20 Dec 2026')
    expect(rangeLabel(timelineRange('week', '2026-12-31'), '2026-12-31')).toBe('28 Dec 2026 – 10 Jan 2027')
    expect(rangeLabel(timelineRange('week', '2026-11-26'), '2026-11-26')).toBe('23 Nov – 6 Dec 2026')
    expect(rangeLabel(timelineRange('month', '2026-02-17'), '2026-02-17')).toBe('February 2026')
  })
})

describe('bars', () => {
  const range = timelineRange('week', '2026-12-07') // 7–20 Dec

  it('treats a start-only or due-only task as one day and an undated task as no bar', () => {
    expect(taskSpan({ startDate: '2026-12-08', dueDate: null })).toEqual({ start: '2026-12-08', end: '2026-12-08' })
    expect(taskSpan({ startDate: null, dueDate: '2026-12-09' })).toEqual({ start: '2026-12-09', end: '2026-12-09' })
    expect(taskSpan({ startDate: null, dueDate: null })).toBeNull()
    expect(barSpan({ startDate: null, dueDate: '2026-12-09' }, range)).toEqual({
      offset: 2,
      length: 1,
      clippedStart: false,
      clippedEnd: false,
    })
  })

  it('places a bar by day offset and length', () => {
    expect(barSpan({ startDate: '2026-12-08', dueDate: '2026-12-10' }, range)).toEqual({
      offset: 1,
      length: 3,
      clippedStart: false,
      clippedEnd: false,
    })
  })

  it('clips a bar at the range edges and drops one entirely outside', () => {
    expect(barSpan({ startDate: '2026-12-01', dueDate: '2026-12-08' }, range)).toEqual({
      offset: 0,
      length: 2,
      clippedStart: true,
      clippedEnd: false,
    })
    expect(barSpan({ startDate: '2026-12-19', dueDate: '2027-01-05' }, range)).toEqual({
      offset: 12,
      length: 2,
      clippedStart: false,
      clippedEnd: true,
    })
    expect(barSpan({ startDate: '2026-11-01', dueDate: '2026-12-06' }, range)).toBeNull()
    expect(barSpan({ startDate: '2026-12-21', dueDate: null }, range)).toBeNull()
  })

  it('converts pixels to days', () => {
    expect(dayFromOffset(0, 56)).toBe(0)
    expect(dayFromOffset(55, 56)).toBe(0)
    expect(dayFromOffset(56, 56)).toBe(1)
    expect(dayFromOffset(-1, 56)).toBe(-1)
    expect(dayDelta(27, 56)).toBe(0)
    expect(dayDelta(29, 56)).toBe(1)
    expect(dayDelta(-29, 56)).toBe(-1)
    expect(Object.is(dayDelta(-10, 56), 0)).toBe(true)
    expect(dayDelta(112, 56)).toBe(2)
  })
})

describe('dragDates', () => {
  const both = { startDate: '2026-12-08', dueDate: '2026-12-10' }

  it('moves both dates by the same days, across a month end', () => {
    expect(dragDates(both, 3, 'move')).toEqual({ startDate: '2026-12-11', dueDate: '2026-12-13' })
    expect(dragDates({ startDate: '2026-01-30', dueDate: '2026-01-31' }, 1, 'move')).toEqual({
      startDate: '2026-01-31',
      dueDate: '2026-02-01',
    })
    expect(dragDates(both, 0, 'move')).toEqual(both)
  })

  it('moves only the dates a one-dated task has', () => {
    expect(dragDates({ startDate: null, dueDate: '2026-12-10' }, -2, 'move')).toEqual({
      startDate: null,
      dueDate: '2026-12-08',
    })
    expect(dragDates({ startDate: '2026-12-10', dueDate: null }, 2, 'move')).toEqual({
      startDate: '2026-12-12',
      dueDate: null,
    })
  })

  it('resizes one edge and never past the other', () => {
    expect(dragDates(both, 2, 'end')).toEqual({ startDate: '2026-12-08', dueDate: '2026-12-12' })
    expect(dragDates(both, -1, 'start')).toEqual({ startDate: '2026-12-07', dueDate: '2026-12-10' })
    expect(dragDates(both, 5, 'start')).toEqual({ startDate: '2026-12-10', dueDate: '2026-12-10' })
    expect(dragDates(both, -9, 'end')).toEqual({ startDate: '2026-12-08', dueDate: '2026-12-08' })
  })

  it('gives a one-dated task both dates when an edge is dragged', () => {
    expect(dragDates({ startDate: '2026-12-08', dueDate: null }, 2, 'end')).toEqual({
      startDate: '2026-12-08',
      dueDate: '2026-12-10',
    })
    expect(dragDates({ startDate: null, dueDate: '2026-12-10' }, -2, 'start')).toEqual({
      startDate: '2026-12-08',
      dueDate: '2026-12-10',
    })
  })

  it('resizes over the leap day', () => {
    expect(dragDates({ startDate: '2024-02-27', dueDate: '2024-02-28' }, 2, 'end')).toEqual({
      startDate: '2024-02-27',
      dueDate: '2024-03-01',
    })
  })

  it('drops an undated task on one day', () => {
    expect(dropDates('2026-12-09')).toEqual({ startDate: '2026-12-09', dueDate: '2026-12-09' })
  })
})

describe('groupTimeline', () => {
  const epicA = { id: 'e1', key: 'V-E1', title: 'Alpha' }
  const epicB = { id: 'e2', key: 'V-E2', title: 'Beta' }
  const ann = { id: 'u1', name: 'Ann' }
  const bob = { id: 'u2', name: 'Bob' }
  const tasks = [
    makeTask('V-3', '2026-12-10', null, { epic: epicB, assignees: [bob] }),
    makeTask('V-1', '2026-12-08', '2026-12-09', { epic: epicA, assignees: [ann, bob] }),
    makeTask('V-2', null, '2026-12-01'),
    makeTask('ME-1', '2026-12-02', null, { projectId: null }),
    makeTask('X-1', '2026-12-03', null, { projectId: 'p9' }),
  ]

  it('groups by epic with No epic last, each lane by date', () => {
    const lanes = groupTimeline(tasks, 'epic')
    expect(lanes.map((lane) => lane.label)).toEqual(['Alpha', 'Beta', 'No epic'])
    expect(lanes[2]!.tasks.map((item) => item.key)).toEqual(['V-2', 'ME-1', 'X-1'])
  })

  it('groups by assignee, a shared task in each lane, Unassigned last', () => {
    const lanes = groupTimeline(tasks, 'assignee')
    expect(lanes.map((lane) => [lane.label, lane.tasks.map((item) => item.key)])).toEqual([
      ['Ann', ['V-1']],
      ['Bob', ['V-1', 'V-3']],
      ['Unassigned', ['V-2', 'ME-1', 'X-1']],
    ])
  })

  it('groups by project: Personal first, then the given order, then others', () => {
    const lanes = groupTimeline(tasks, 'project', [{ id: 'p1', name: 'Veerify' }])
    expect(lanes.map((lane) => lane.label)).toEqual(['Personal', 'Veerify', 'Other project'])
  })

  it('names the workspace in project lanes when projects span workspaces', () => {
    const projects = [
      { id: 'p1', name: 'Veerify', organizationName: 'Acme' },
      { id: 'p9', name: 'Veerify', organizationName: 'Globex' },
    ]
    const lanes = groupTimeline(tasks, 'project', projects)
    const label = (id: string) => lanes.find((lane) => lane.id === id)?.label
    expect(label('project:p1')).toBe('Veerify · Acme')
    expect(label('project:p9')).toBe('Veerify · Globex')
    expect(groupTimeline(tasks, 'project', [projects[0]!]).map((lane) => lane.label)).toContain('Veerify')
  })

  it('puts everything in one lane for none, and no lanes without tasks', () => {
    expect(groupTimeline(tasks, 'none')[0]!.tasks).toHaveLength(5)
    expect(groupTimeline([], 'none')).toEqual([])
    expect(groupTimeline([], 'epic')).toEqual([])
  })
})
