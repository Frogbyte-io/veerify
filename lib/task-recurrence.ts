/**
 * Repeat rules of recurring tasks (`task.recurrence`): every N days, weeks (optionally on chosen weekdays) or months,
 * counted from the due date or, for "after done" rules, from the day the task was completed. When a recurring task
 * is completed the next occurrence is created with `nextOccurrenceDates` (`server/services/tasks/recurrence.ts`).
 * Calendar dates are `YYYY-MM-DD` strings with UTC arithmetic only (`lib/task-timeline.ts`).
 */
import { addDays, addMonths, diffDays, mondayOf } from '~/lib/task-timeline'

export const RECURRENCE_FREQS = ['daily', 'weekly', 'monthly'] as const
export type RecurrenceFreq = (typeof RECURRENCE_FREQS)[number]

export const RECURRENCE_INTERVAL_MAX = 99

export type TaskRecurrence = {
  freq: RecurrenceFreq
  /** Every `interval` days, weeks or months (1-99). */
  interval: number
  /** Weekly rules only: 0 (Sunday) to 6 (Saturday), sorted; empty means the due date's own weekday. */
  weekdays: number[]
  /** Count from the completion date instead of the due date. */
  fromCompletion: boolean
  /**
   * Monthly rules only: the day of month the task is due on (1-31), from its due date. Each next due date takes it,
   * clamped to the month's last day, so 31 Jan → 28 Feb → 31 Mar. Null until the task has a due date. Set by the
   * server (`anchorRecurrence`), never by the client.
   */
  monthDay: number | null
}

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** Monday-first order for pickers. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

/** A rule as stored, or null for anything that is not one. */
export function parseRecurrence(raw: unknown): TaskRecurrence | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (!(RECURRENCE_FREQS as readonly unknown[]).includes(value.freq)) return null
  const interval = value.interval === undefined ? 1 : value.interval
  if (
    typeof interval !== 'number' ||
    !Number.isInteger(interval) ||
    interval < 1 ||
    interval > RECURRENCE_INTERVAL_MAX
  ) {
    return null
  }
  const days = Array.isArray(value.weekdays) ? value.weekdays : []
  if (days.some((day) => typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6)) return null
  const freq = value.freq as RecurrenceFreq
  const monthDay = value.monthDay
  return {
    freq,
    interval,
    weekdays: freq === 'weekly' ? [...new Set(days as number[])].sort((a, b) => a - b) : [],
    fromCompletion: value.fromCompletion === true,
    monthDay:
      freq === 'monthly' &&
      typeof monthDay === 'number' &&
      Number.isInteger(monthDay) &&
      monthDay >= 1 &&
      monthDay <= 31
        ? monthDay
        : null,
  }
}

/** The rule with its anchor day taken from `dueDate` (monthly rules; kept as it was without a due date). */
export function anchorRecurrence(rule: TaskRecurrence, dueDate: string | null): TaskRecurrence {
  if (rule.freq !== 'monthly') return { ...rule, monthDay: null }
  return { ...rule, monthDay: dueDate ? Number(dueDate.slice(8, 10)) : rule.monthDay }
}

/** Whether two rules repeat the same way (the anchor day follows the due date and is not a change of the rule). */
export function sameRecurrence(a: TaskRecurrence | null, b: TaskRecurrence | null): boolean {
  if (!a || !b) return a === b
  return JSON.stringify({ ...a, monthDay: null }) === JSON.stringify({ ...b, monthDay: null })
}

/** `months` calendar months after `date`, on `day` (clamped to that month's last day). */
function addMonthsOnDay(date: string, months: number, day: number): string {
  const target = addMonths(`${date.slice(0, 8)}01`, months)
  const last = Number(addDays(addMonths(target, 1), -1).slice(8, 10))
  return `${target.slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`
}

function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

/** The first date after `base` the rule falls on. */
export function nextDueDate(rule: TaskRecurrence, base: string): string {
  if (rule.freq === 'daily') return addDays(base, rule.interval)
  if (rule.freq === 'monthly') {
    // From the due date: the anchor day; "after done": the completion day (clamped).
    const day = (!rule.fromCompletion && rule.monthDay) || Number(base.slice(8, 10))
    return addMonthsOnDay(base, rule.interval, day)
  }
  if (!rule.weekdays.length) return addDays(base, 7 * rule.interval)
  // Chosen weekdays in every `interval`-th Monday-based week, counted from the week of `base`.
  const firstMonday = mondayOf(base)
  for (let offset = 1; offset <= 7 * rule.interval + 7; offset++) {
    const day = addDays(base, offset)
    const week = Math.floor(diffDays(firstMonday, mondayOf(day)) / 7)
    if (week % rule.interval === 0 && rule.weekdays.includes(weekday(day))) return day
  }
  return addDays(base, 7 * rule.interval)
}

/**
 * Dates of the next occurrence: the due date moves on from the due date (or from `completedOn` for "after done"
 * rules and tasks without a due date), and a start date keeps its distance to the due date.
 */
export function nextOccurrenceDates(
  rule: TaskRecurrence,
  task: { startDate: string | null; dueDate: string | null },
  completedOn: string
): { startDate: string | null; dueDate: string } {
  const base = rule.fromCompletion || !task.dueDate ? completedOn : task.dueDate
  // Without a due date the stored anchor is stale: count from the completion day.
  const dueDate = nextDueDate(task.dueDate ? rule : { ...rule, monthDay: null }, base)
  const startDate = task.startDate && task.dueDate ? addDays(dueDate, -diffDays(task.startDate, task.dueDate)) : null
  return { startDate, dueDate }
}

const UNITS: Record<RecurrenceFreq, [string, string]> = {
  daily: ['day', 'days'],
  weekly: ['week', 'weeks'],
  monthly: ['month', 'months'],
}

/**
 * "Every 2 weeks on Mon, Wed", "Every day", "Does not repeat". `dated: false` (a task without a due date) leaves out
 * a monthly anchor day, which is stale then: the next one counts from the completion day.
 */
export function describeRecurrence(rule: TaskRecurrence | null, { dated = true }: { dated?: boolean } = {}): string {
  if (!rule) return 'Does not repeat'
  const [one, many] = UNITS[rule.freq]
  let text = rule.interval === 1 ? `Every ${one}` : `Every ${rule.interval} ${many}`
  if (rule.weekdays.length) {
    text += ` on ${WEEKDAY_ORDER.filter((day) => rule.weekdays.includes(day))
      .map((day) => WEEKDAY_LABELS[day])
      .join(', ')}`
  }
  if (rule.freq === 'monthly' && rule.monthDay && !rule.fromCompletion && dated) text += ` on day ${rule.monthDay}`
  if (rule.fromCompletion) text += ' after done'
  return text
}
