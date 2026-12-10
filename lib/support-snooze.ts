/**
 * Snooze times offered in the Inbox (#39), in the viewer's own time zone: tomorrow and next Monday at 9:00. A custom
 * time comes from a `datetime-local` field. The server accepts any time in the next 365 days.
 */
export const SNOOZE_HOUR = 9

/** Tomorrow at 9:00 local time. */
export function snoozeTomorrow(now: Date = new Date()): Date {
  const at = new Date(now)
  at.setDate(at.getDate() + 1)
  at.setHours(SNOOZE_HOUR, 0, 0, 0)
  return at
}

/** The next Monday at 9:00 local time (a week ahead when today is Monday). */
export function snoozeNextMonday(now: Date = new Date()): Date {
  const at = new Date(now)
  const days = (8 - at.getDay()) % 7 || 7
  at.setDate(at.getDate() + days)
  at.setHours(SNOOZE_HOUR, 0, 0, 0)
  return at
}

/** A `datetime-local` value as a Date, or null when empty or not in the future. */
export function snoozeFromLocalInput(value: string, now: Date = new Date()): Date | null {
  if (!value) return null
  const at = new Date(value)
  return Number.isNaN(at.getTime()) || at.getTime() <= now.getTime() ? null : at
}

/** `YYYY-MM-DDTHH:mm` for a `datetime-local` field's `min` / default value, in local time. */
export function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** "Tue, Dec 15, 9:00" style label in the viewer's locale. */
export function formatSnoozeTime(value: string | Date): string {
  return new Date(value).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
