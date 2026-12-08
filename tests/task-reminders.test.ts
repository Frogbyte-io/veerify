import { describe, expect, it, vi } from 'vitest'

vi.mock('~/server/database/drizzle', () => ({ db: {} }))
vi.mock('~/server/utils/notifications', () => ({
  insertNotification: vi.fn(),
  announceNotification: vi.fn(),
  prefersNotification: () => true,
}))
vi.mock('~/server/utils/project-access', () => ({ hasProjectAccess: vi.fn() }))

const { reminderDueNow, reminderSettings } = await import('~/server/services/tasks/reminders')

describe('reminderDueNow', () => {
  // 2026-12-07 08:30 UTC
  const now = new Date('2026-12-07T08:30:00Z')

  it('sends on the due date once the local hour has come', () => {
    expect(reminderDueNow({ dueDate: '2026-12-07', now, timeZone: 'UTC', hour: 8 })).toBe(true)
    expect(reminderDueNow({ dueDate: '2026-12-07', now, timeZone: 'UTC', hour: 9 })).toBe(false)
  })

  it('uses the calendar date and hour of the timezone, east and west of UTC', () => {
    // Oslo is UTC+1 in December: 09:30 local.
    expect(reminderDueNow({ dueDate: '2026-12-07', now, timeZone: 'Europe/Oslo', hour: 9 })).toBe(true)
    // Tokyo is 17:30 on the 7th; Honolulu is 22:30 on the 6th.
    expect(reminderDueNow({ dueDate: '2026-12-07', now, timeZone: 'Asia/Tokyo', hour: 17 })).toBe(true)
    expect(reminderDueNow({ dueDate: '2026-12-07', now, timeZone: 'Pacific/Honolulu', hour: 0 })).toBe(false)
    expect(reminderDueNow({ dueDate: '2026-12-06', now, timeZone: 'Pacific/Honolulu', hour: 22 })).toBe(true)
  })

  it('never sends for another day: before it, or after it (the task is overdue by then)', () => {
    expect(reminderDueNow({ dueDate: '2026-12-08', now, timeZone: 'UTC', hour: 0 })).toBe(false)
    expect(reminderDueNow({ dueDate: '2026-12-06', now, timeZone: 'UTC', hour: 0 })).toBe(false)
  })
})

describe('reminderSettings', () => {
  it('defaults to 09:00 UTC', () => {
    expect(reminderSettings(null)).toEqual({ hour: 9, timeZone: 'UTC' })
    expect(reminderSettings({ notificationPreferences: {} })).toEqual({ hour: 9, timeZone: 'UTC' })
  })

  it('reads the saved hour and timezone and ignores bad values', () => {
    const prefs = (value: Record<string, unknown>) => reminderSettings({ notificationPreferences: value })
    expect(prefs({ taskReminderHour: 7, taskReminderTimeZone: 'Europe/Oslo' })).toEqual({
      hour: 7,
      timeZone: 'Europe/Oslo',
    })
    expect(prefs({ taskReminderHour: 24, taskReminderTimeZone: 'Mars/Base' })).toEqual({ hour: 9, timeZone: 'UTC' })
    expect(prefs({ taskReminderHour: '7' })).toEqual({ hour: 9, timeZone: 'UTC' })
  })
})
