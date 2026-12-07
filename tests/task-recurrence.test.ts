import { describe, expect, it } from 'vitest'
import {
  anchorRecurrence,
  describeRecurrence,
  nextDueDate,
  nextOccurrenceDates,
  parseRecurrence,
  sameRecurrence,
} from '~/lib/task-recurrence'

describe('parseRecurrence', () => {
  it('keeps a valid rule and normalises weekdays', () => {
    expect(parseRecurrence({ freq: 'weekly', interval: 2, weekdays: [3, 1, 1] })).toEqual({
      freq: 'weekly',
      interval: 2,
      weekdays: [1, 3],
      fromCompletion: false,
      monthDay: null,
    })
    expect(parseRecurrence({ freq: 'daily' })).toEqual({
      freq: 'daily',
      interval: 1,
      weekdays: [],
      fromCompletion: false,
      monthDay: null,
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

describe('monthly rules keep their day of month', () => {
  const monthly = (dueDate: string, extra: Record<string, unknown> = {}) =>
    anchorRecurrence(parseRecurrence({ freq: 'monthly', interval: 1, ...extra })!, dueDate)
  const chain = (rule: ReturnType<typeof monthly>, from: string, steps: number) => {
    const dates: string[] = []
    let due = from
    for (let i = 0; i < steps; i++) dates.push((due = nextDueDate(rule, due)))
    return dates
  }

  it('31 Jan → 28 Feb → 31 Mar, and 29 Feb in a leap year', () => {
    expect(monthly('2027-01-31').monthDay).toBe(31)
    expect(chain(monthly('2027-01-31'), '2027-01-31', 3)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30'])
    expect(chain(monthly('2028-01-31'), '2028-01-31', 2)).toEqual(['2028-02-29', '2028-03-31'])
  })

  it('the 30th → the end of February → 30 Mar', () => {
    expect(chain(monthly('2027-01-30'), '2027-01-30', 2)).toEqual(['2027-02-28', '2027-03-30'])
    expect(chain(monthly('2026-12-30', { interval: 2 }), '2026-12-30', 2)).toEqual(['2027-02-28', '2027-04-30'])
  })

  it('after-done rules count from the completion day instead of the anchor', () => {
    const rule = monthly('2027-01-31', { fromCompletion: true })
    expect(nextOccurrenceDates(rule, { startDate: null, dueDate: '2027-01-31' }, '2027-01-31').dueDate).toBe(
      '2027-02-28'
    )
    expect(nextOccurrenceDates(rule, { startDate: null, dueDate: '2027-01-31' }, '2027-03-15').dueDate).toBe(
      '2027-04-15'
    )
  })

  it('the anchor comes from the due date, and is not a change of the rule', () => {
    const rule = parseRecurrence({ freq: 'monthly', monthDay: 31 })!
    expect(rule.monthDay).toBe(31)
    expect(anchorRecurrence(rule, '2027-02-15').monthDay).toBe(15)
    expect(anchorRecurrence(rule, null).monthDay).toBe(31)
    expect(anchorRecurrence(parseRecurrence({ freq: 'weekly', monthDay: 3 })!, '2027-02-15').monthDay).toBeNull()
    expect(sameRecurrence(rule, { ...rule, monthDay: 2 })).toBe(true)
    expect(sameRecurrence(rule, { ...rule, interval: 2 })).toBe(false)
    expect(describeRecurrence(rule)).toBe('Every month on day 31')
    // Without a due date the anchor is stale and not shown.
    expect(describeRecurrence(rule, { dated: false })).toBe('Every month')
  })
})

describe('nextOccurrenceDates', () => {
  const weekly = parseRecurrence({ freq: 'weekly', interval: 1 })!

  it('ignores a monthly anchor once the due date is cleared', () => {
    const anchored = { ...parseRecurrence({ freq: 'monthly', interval: 1 })!, monthDay: 31 }
    expect(nextOccurrenceDates(anchored, { startDate: null, dueDate: null }, '2027-02-15').dueDate).toBe('2027-03-15')
  })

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
    expect(
      describeRecurrence(parseRecurrence({ freq: 'monthly', interval: 3, fromCompletion: true, monthDay: null }))
    ).toBe('Every 3 months after done')
    expect(describeRecurrence(null)).toBe('Does not repeat')
  })
})
