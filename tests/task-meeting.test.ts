import { describe, expect, it } from 'vitest'
import {
  changedFields,
  decisionText,
  describePatch,
  meetingProgress,
  meetingRecap,
  newCardPatch,
  nextMeetingAt,
  wallTimeToInstant,
  type MeetingAgenda,
  type MeetingDecision,
} from '~/lib/task-meeting'

const names = { u1: 'Alex', u2: 'Sam' }
const agenda: MeetingAgenda = {
  wins: ['w1', 'w2'],
  stuck: [{ taskId: 's1', reasons: [{ kind: 'overdue', since: '2026-12-01' }] }],
  unowned: ['o1', 'o2'],
  new: ['n1'],
}

function decision(partial: Partial<MeetingDecision>): MeetingDecision {
  return {
    id: 'd',
    step: 'unowned',
    kind: 'change',
    text: '',
    who: null,
    items: [],
    byUserId: 'u1',
    at: '2026-12-05T10:00:00.000Z',
    undoneAt: null,
    ...partial,
  }
}

const item = (taskId: string, after = {}, before = {}) => ({
  taskId,
  key: taskId.toUpperCase(),
  title: `Task ${taskId}`,
  before,
  after,
  updatedAt: null,
})

describe('changes in words', () => {
  it('keeps only what differs, assignees as a set', () => {
    expect(
      changedFields(
        { status: 'todo', priority: 'none', assigneeIds: ['u1', 'u2'], dueDate: null },
        { status: 'todo', priority: 'high', assigneeIds: ['u2', 'u1'], dueDate: '2026-12-20' }
      )
    ).toEqual({ priority: 'high', dueDate: '2026-12-20' })
  })

  it('describes each field', () => {
    expect(describePatch({ priority: 'high', status: 'todo', dueDate: '2026-12-20', assigneeIds: ['u1'] }, names)).toBe(
      'priority High, to Todo, due 2026-12-20, Alex takes it'
    )
    expect(describePatch({ status: 'done', assigneeIds: [] })).toBe('closed, up for grabs')
    expect(describePatch({ priority: 'none', dueDate: null, assigneeIds: ['u1', 'u2'] }, names)).toBe(
      'no priority, no due date, Alex and Sam take it'
    )
  })

  it('writes the log line per kind', () => {
    expect(decisionText({ kind: 'note', note: 'not_now', items: [item('o1')] })).toBe('O1: not now')
    expect(decisionText({ kind: 'create', items: [item('x1')] })).toBe('New X1: Task x1')
    expect(decisionText({ kind: 'sort', items: [item('n1'), item('n2')] })).toBe('Sorted 2 new tasks on the board')
    expect(decisionText({ kind: 'change', items: [item('o1', { assigneeIds: ['u2'] })] }, names)).toBe(
      'O1: Sam takes it'
    )
  })
})

describe('progress and recap', () => {
  const decisions = [
    decision({
      id: 'a',
      step: 'unowned',
      who: 'u1',
      items: [item('o1', { assigneeIds: ['u1'] })],
      text: 'O1: Alex takes it',
    }),
    decision({
      id: 'b',
      step: 'stuck',
      kind: 'note',
      note: 'on_track',
      items: [item('s1')],
      text: 'S1: still on track',
    }),
    decision({
      id: 'c',
      step: 'unowned',
      undoneAt: '2026-12-05T10:01:00.000Z',
      items: [item('o2', { status: 'backlog' })],
    }),
    decision({
      id: 'd',
      step: 'new',
      kind: 'sort',
      text: 'Sorted',
      items: [
        item('n1', { priority: 'high', assigneeIds: ['u2'] }),
        { ...item('n9', { priority: 'low' }), undone: true },
      ],
    }),
  ]

  it('counts decided cards, ignoring undone ones', () => {
    expect(meetingProgress({ agenda, decisions })).toEqual({ decided: 3, total: 4 })
  })

  it('groups live lines per person, Team last, and splits a sort per task', () => {
    const recap = meetingRecap(
      { agenda, decisions, startedAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:25:00.000Z' },
      names
    )
    expect(recap).toEqual({
      groups: [
        { who: 'u1', name: 'Alex', lines: ['O1: Alex takes it'] },
        { who: 'u2', name: 'Sam', lines: ['N1: priority High, Sam takes it'] },
        { who: null, name: 'Team', lines: ['S1: still on track'] },
      ],
      wins: 2,
      decisions: 3,
      minutes: 25,
    })
  })
})

describe('new card', () => {
  const task = {
    id: 'n1',
    key: 'ACME-1',
    title: 'New',
    type: 'task' as const,
    status: 'backlog' as const,
    priority: 'none' as const,
    dueDate: null,
    assignees: [],
    createdAt: '2026-12-05T10:00:00.000Z',
  }
  it('writes what Sort in rounds would', () => {
    expect(newCardPatch(task, { priority: 'high', start: 'now', who: 'u1' })).toEqual({
      priority: 'high',
      status: 'todo',
      assigneeIds: ['u1'],
    })
    expect(newCardPatch(task, { start: 'later', who: 'u1' })).toEqual({})
    expect(newCardPatch(task, { start: 'wontdo' })).toEqual({ status: 'done' })
  })
})

describe('next meeting', () => {
  it('converts wall times in a zone', () => {
    expect(wallTimeToInstant('2026-12-11', '10:00', 'Europe/Oslo').toISOString()).toBe('2026-12-11T09:00:00.000Z')
    expect(wallTimeToInstant('2026-07-10', '10:00', 'Europe/Oslo').toISOString()).toBe('2026-07-10T08:00:00.000Z')
    expect(wallTimeToInstant('2026-12-11', '10:00', 'America/New_York').toISOString()).toBe('2026-12-11T15:00:00.000Z')
  })

  it('finds the next weekday and time, keeping a meeting under way', () => {
    const friday10 = { weekday: 5, time: '10:00', timeZone: 'Europe/Oslo' }
    // Wednesday 9 Dec 2026.
    expect(nextMeetingAt(friday10, new Date('2026-12-09T12:00:00Z')).toISOString()).toBe('2026-12-11T09:00:00.000Z')
    // Friday, one hour into the meeting: still this one.
    expect(nextMeetingAt(friday10, new Date('2026-12-11T10:00:00Z')).toISOString()).toBe('2026-12-11T09:00:00.000Z')
    // Friday evening: next week.
    expect(nextMeetingAt(friday10, new Date('2026-12-11T18:00:00Z')).toISOString()).toBe('2026-12-18T09:00:00.000Z')
    // An unknown zone falls back to UTC.
    expect(
      nextMeetingAt({ ...friday10, timeZone: 'Nowhere/City' }, new Date('2026-12-09T12:00:00Z')).toISOString()
    ).toBe('2026-12-11T10:00:00.000Z')
  })
})
