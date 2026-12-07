import { describe, expect, it } from 'vitest'
import { describeRecurrence, nextOccurrenceDates, nextDueDate, parseRecurrence } from '~/lib/task-recurrence'

describe('parseRecurrence', () => {
  it('keeps a valid rule and normalises weekdays', () => {
    expect(parseRecurrence({ freq: 'weekly', interval: 2, weekdays: [3, 1, 1] })).toEqual({
      freq: 'weekly',
      interval: 2,
      weekdays: [1, 3],
      fromCompletion: false,
    })
    expect(parseRecurrence({ freq: 'daily' })).toEqual({
      freq: 'daily',
      interval: 1,
      weekdays: [],
      fromCompletion: false,
    })
  })

  it('drops weekdays outside weekly rules and refuses junk', () => {
    expect(parseRecurrence({ freq: 'monthly', interval: 1, weekdays: [1] })?.weekdays).toEqual([])
    expect(parseRecurrence(null)).toBeNull()
    expect(parseRecurrence({ freq: 'yearly' })).toBeNull()
    expect(parseRecurrence({ freq: 'daily', interval: 0 })).toBeNull()
    expect(parseRecurrence({ freq: 'daily', interval: 100 })).toBeNull()
    expect(parseRecurrence({ freq: 'weekly', weekdays: [7] })).toBeNull()
  })
})

describe('nextDueDate', () => {
  const rule = (value: Record<string, unknown>) => parseRecurrence(value)!

  it('adds days, weeks and months', () => {
    expect(nextDueDate(rule({ freq: 'daily', interval: 3 }), '2026-12-30')).toBe('2027-01-02')
    expect(nextDueDate(rule({ freq: 'weekly', interval: 2 }), '2026-12-07')).toBe('2026-12-21')
    expect(nextDueDate(rule({ freq: 'monthly', interval: 1 }), '2027-01-31')).toBe('2027-02-28')
    expect(nextDueDate(rule({ freq: 'monthly', interval: 12 }), '2024-02-29')).toBe('2025-02-28')
  })

  it('finds the next chosen weekday, skipping weeks for an interval', () => {
    // 2026-12-07 is a Monday. Mon (1) and Wed (3).
    const monWed = rule({ freq: 'weekly', interval: 1, weekdays: [1, 3] })
    expect(nextDueDate(monWed, '2026-12-07')).toBe('2026-12-09')
    expect(nextDueDate(monWed, '2026-12-09')).toBe('2026-12-14')
    // Every second week: after Wednesday the next Monday is two weeks on.
    const fortnight = rule({ freq: 'weekly', interval: 2, weekdays: [1, 3] })
    expect(nextDueDate(fortnight, '2026-12-07')).toBe('2026-12-09')
    expect(nextDueDate(fortnight, '2026-12-09')).toBe('2026-12-21')
    // Sunday (0) counts as the end of its Monday-based week.
    expect(nextDueDate(rule({ freq: 'weekly', interval: 1, weekdays: [0] }), '2026-12-07')).toBe('2026-12-13')
  })
})

describe('nextOccurrenceDates', () => {
  const weekly = parseRecurrence({ freq: 'weekly', interval: 1 })!

  it('moves the due date on from the due date and keeps the start gap', () => {
    expect(nextOccurrenceDates(weekly, { startDate: '2026-12-05', dueDate: '2026-12-07' }, '2026-12-20')).toEqual({
      startDate: '2026-12-12',
      dueDate: '2026-12-14',
    })
  })

  it('counts from the completion date for after-done rules or tasks without a due date', () => {
    const afterDone = parseRecurrence({ freq: 'daily', interval: 2, fromCompletion: true })!
    expect(nextOccurrenceDates(afterDone, { startDate: null, dueDate: '2026-12-01' }, '2026-12-10')).toEqual({
      startDate: null,
      dueDate: '2026-12-12',
    })
    expect(nextOccurrenceDates(weekly, { startDate: '2026-12-01', dueDate: null }, '2026-12-10')).toEqual({
      startDate: null,
      dueDate: '2026-12-17',
    })
  })
})

describe('describeRecurrence', () => {
  it('reads like a sentence', () => {
    expect(describeRecurrence(parseRecurrence({ freq: 'daily' }))).toBe('Every day')
    expect(describeRecurrence(parseRecurrence({ freq: 'weekly', interval: 2, weekdays: [1, 3] }))).toBe(
      'Every 2 weeks on Mon, Wed'
    )
    expect(describeRecurrence(parseRecurrence({ freq: 'monthly', interval: 3, fromCompletion: true }))).toBe(
      'Every 3 months after done'
    )
    expect(describeRecurrence(null)).toBe('Does not repeat')
  })
})
