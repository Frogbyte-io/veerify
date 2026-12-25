/**
 * Snooze times offered in the Inbox (#39), in the viewer's own time zone: tomorrow and next Monday at 9:00. A custom
 * time comes from a `datetime-local` field. The server accepts any time in the next 365 days.
 */
export const SNOOZE_HOUR = 9

/** How far ahead a snooze may run; the API refuses anything later. */
export const SNOOZE_MAX_MS = 365 * 24 * 3600_000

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

/**
 * Why a `datetime-local` value cannot be a snooze time, or null when it can (or is still empty). A wall time the
 * clocks skip (a daylight-saving gap, e.g. 02:30 on the spring-forward night) would silently become another hour, so
 * it is refused rather than moved.
 */
export function snoozeInputError(value: string, now: Date = new Date()): string | null {
  if (!value) return null
  const at = new Date(value)
  const ms = at.getTime()
  if (Number.isNaN(ms)) return 'Enter a date and time'
  if (toLocalInput(at) !== value.slice(0, 16)) return 'That time is skipped by a clock change here'
  if (ms <= now.getTime()) return 'Pick a time in the future'
  if (ms > now.getTime() + SNOOZE_MAX_MS) return 'Pick a time within the next 365 days'
  return null
}

/** A `datetime-local` value as a Date, or null when empty or not a valid snooze time (`snoozeInputError`). */
export function snoozeFromLocalInput(value: string, now: Date = new Date()): Date | null {
  if (!value || snoozeInputError(value, now)) return null
  return new Date(value)
}

/**
 * The patch that undoes a status change, given the status it replaced (`previous` in the server's answer). A snooze
 * comes back with its wake time; whether that time has passed meanwhile, and the conversation comes back open instead,
 * is for the server's clock to say (`openIfPast`), never the browser's (#241).
 */
export function undoStatusPatch(previous: { status: string; snoozedUntil?: string | Date | null }): {
  status: string
  snoozedUntil?: string | null
  openIfPast?: boolean
} {
  if (previous.status !== 'snoozed') return { status: previous.status }
  if (!previous.snoozedUntil) return { status: 'snoozed', snoozedUntil: null }
  return { status: 'snoozed', snoozedUntil: new Date(previous.snoozedUntil).toISOString(), openIfPast: true }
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
