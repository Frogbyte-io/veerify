/**
 * Pure helpers for the Timeline layout. Dates are calendar dates as `YYYY-MM-DD` strings; all arithmetic is on
 * UTC midnights, so no local timezone or daylight-saving change can shift a day. "Today" is the only date that
 * depends on a timezone (`todayInZone`).
 */

export const TIMELINE_SCALES = ['week', 'month'] as const
export type TimelineScale = (typeof TIMELINE_SCALES)[number]

/** Lane groupings per page: the project page groups by epic or assignee, the cross-project pages by project. */
export const TIMELINE_LANES = ['epic', 'assignee', 'project'] as const
export type TimelineLanes = (typeof TIMELINE_LANES)[number] | 'none'

/** Pixels per day at each scale. */
export const TIMELINE_DAY_WIDTH: Record<TimelineScale, number> = { week: 56, month: 26 }

const DAY_MS = 24 * 60 * 60 * 1000
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function toUtc(date: string): number {
  const match = DATE_PATTERN.exec(date)
  if (!match) throw new Error(`Not a calendar date: ${date}`)
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  return fromUtc(toUtc(date) + days * DAY_MS)
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function diffDays(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS)
}

/** The Monday on or before `date`. */
export function mondayOf(date: string): string {
  const weekday = new Date(toUtc(date)).getUTCDay() // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7))
}

/** The same day `months` later, clamped to the month's end (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: string, months: number): string {
  const at = new Date(toUtc(date))
  const year = at.getUTCFullYear()
  const month = at.getUTCMonth() + months
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return fromUtc(Date.UTC(year, month, Math.min(at.getUTCDate(), last)))
}

/** Today in `timeZone` (the browser's own when absent). */
export function todayInZone(timeZone?: string, now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

export type TimelineRange = { scale: TimelineScale; start: string; end: string; days: string[] }

/**
 * The visible days around `anchor`: a week scale shows 14 days from the Monday of the anchor's week; a month
 * scale shows 6 weeks from the Monday on or before the 1st of the anchor's month.
 */
export function timelineRange(scale: TimelineScale, anchor: string): TimelineRange {
  const start = scale === 'week' ? mondayOf(anchor) : mondayOf(`${anchor.slice(0, 7)}-01`)
  const count = scale === 'week' ? 14 : 42
  const days = Array.from({ length: count }, (_, index) => addDays(start, index))
  return { scale, start, end: days[days.length - 1]!, days }
}

/** The anchor one step earlier (-1) or later (+1): a week, or a calendar month. */
export function shiftAnchor(scale: TimelineScale, anchor: string, direction: -1 | 1): string {
  return scale === 'week' ? addDays(anchor, 7 * direction) : addMonths(`${anchor.slice(0, 7)}-01`, direction)
}

export type DatedTask = { startDate: string | null; dueDate: string | null }
export type TaskDates = { startDate: string | null; dueDate: string | null }

/** The first and last day a task covers; a task with one date covers that day. Null when it has none. */
export function taskSpan(task: DatedTask): { start: string; end: string } | null {
  const start = task.startDate || task.dueDate
  const end = task.dueDate || task.startDate
  if (!start || !end) return null
  return start <= end ? { start, end } : { start: end, end: start }
}

export type BarSpan = {
  /** Day index of the bar's first visible day within the range. */
  offset: number
  /** Visible days. */
  length: number
  /** The task starts before / ends after the range. */
  clippedStart: boolean
  clippedEnd: boolean
}

/** Where a task's bar sits in `range`, or null when it is undated or entirely outside. */
export function barSpan(task: DatedTask, range: { start: string; end: string }): BarSpan | null {
  const span = taskSpan(task)
  if (!span || span.end < range.start || span.start > range.end) return null
  const first = span.start < range.start ? range.start : span.start
  const last = span.end > range.end ? range.end : span.end
  return {
    offset: diffDays(range.start, first),
    length: diffDays(first, last) + 1,
    clippedStart: span.start < range.start,
    clippedEnd: span.end > range.end,
  }
}

export type DragEdge = 'move' | 'start' | 'end'

/**
 * The dates after dragging a bar by `deltaDays`. `move` shifts every date the task has; `start` / `end` move one
 * side and stop at the other (a bar is at least one day). An edge drag on a one-dated task gives it both dates,
 * its single day becoming the side that stays.
 */
export function dragDates(task: DatedTask, deltaDays: number, edge: DragEdge): TaskDates {
  const span = taskSpan(task)
  if (!span || deltaDays === 0) return { startDate: task.startDate, dueDate: task.dueDate }
  if (edge === 'move') {
    return {
      startDate: task.startDate ? addDays(task.startDate, deltaDays) : null,
      dueDate: task.dueDate ? addDays(task.dueDate, deltaDays) : null,
    }
  }
  if (edge === 'start') {
    const start = addDays(span.start, deltaDays)
    return { startDate: start > span.end ? span.end : start, dueDate: span.end }
  }
  const end = addDays(span.end, deltaDays)
  return { startDate: span.start, dueDate: end < span.start ? span.start : end }
}

/** An undated task dropped on `day` starts and is due that day. */
export function dropDates(day: string): TaskDates {
  return { startDate: day, dueDate: day }
}

/** The day index under `px` pixels from the first day's left edge (may be outside the range). */
export function dayFromOffset(px: number, dayWidth: number): number {
  return Math.floor(px / dayWidth)
}

/** Whole days a pointer moved by `px`, rounded to the nearest day. */
export function dayDelta(px: number, dayWidth: number): number {
  const days = Math.round(px / dayWidth)
  return days === 0 ? 0 : days // no -0
}

export type TimelineTask = DatedTask & {
  id: string
  key: string
  title: string
  projectId: string | null
  epic: { id: string; key: string; title: string } | null
  assignees: { id: string; name: string }[]
}

export type TimelineLane<T> = { id: string; label: string; tasks: T[] }

/** Tasks by start (then due, then key), undated ones last. */
function byDate<T extends TimelineTask>(a: T, b: T): number {
  const left = taskSpan(a)
  const right = taskSpan(b)
  if (!left || !right) return left ? -1 : right ? 1 : a.key.localeCompare(b.key)
  return left.start.localeCompare(right.start) || left.end.localeCompare(right.end) || a.key.localeCompare(b.key)
}

/**
 * Lanes of tasks, each sorted by date. `epic`: by epic title, "No epic" last. `assignee`: one lane per person (a
 * task with two assignees is in both), by name, "Unassigned" last. `project`: "Personal" first, then `projects` in
 * their order, then any other project. `none`: one lane. Empty lanes are left out.
 */
export function groupTimeline<T extends TimelineTask>(
  tasks: readonly T[],
  by: TimelineLanes,
  projects: readonly { id: string; name: string; organizationName?: string | null }[] = []
): TimelineLane<T>[] {
  const sorted = [...tasks].sort(byDate)
  const workspaces = new Set(projects.map((project) => project.organizationName ?? ''))
  const projectLabel = (project: { name: string; organizationName?: string | null }) =>
    workspaces.size > 1 && project.organizationName ? `${project.name} · ${project.organizationName}` : project.name
  if (by === 'none') return sorted.length ? [{ id: 'all', label: 'Tasks', tasks: sorted }] : []
  const lanes = new Map<string, TimelineLane<T>>()
  const add = (id: string, label: string, item: T) => {
    const lane = lanes.get(id) ?? { id, label, tasks: [] }
    lane.tasks.push(item)
    lanes.set(id, lane)
  }
  for (const item of sorted) {
    if (by === 'epic') {
      if (item.epic) add(`epic:${item.epic.id}`, item.epic.title, item)
      else add('epic:none', 'No epic', item)
    } else if (by === 'assignee') {
      if (!item.assignees.length) add('assignee:none', 'Unassigned', item)
      for (const person of item.assignees) add(`assignee:${person.id}`, person.name, item)
    } else if (item.projectId === null) add('project:personal', 'Personal', item)
    else {
      const found = projects.find((project) => project.id === item.projectId)
      add(`project:${item.projectId}`, found ? projectLabel(found) : 'Other project', item)
    }
  }
  const list = [...lanes.values()]
  if (by === 'project') {
    const order = (lane: TimelineLane<T>) => {
      if (lane.id === 'project:personal') return -1
      const index = projects.findIndex((project) => `project:${project.id}` === lane.id)
      return index === -1 ? projects.length : index
    }
    return list.sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label))
  }
  const last = by === 'epic' ? 'epic:none' : 'assignee:none'
  return list.sort((a, b) => Number(a.id === last) - Number(b.id === last) || a.label.localeCompare(b.label))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** `{ weekday: 'Mon', day: 3, month: 'Dec', year: 2026 }` for a calendar date. */
export function dayParts(date: string): { weekday: string; day: number; month: string; year: number } {
  const at = new Date(toUtc(date))
  return {
    weekday: WEEKDAYS[at.getUTCDay()]!,
    day: at.getUTCDate(),
    month: MONTHS[at.getUTCMonth()]!,
    year: at.getUTCFullYear(),
  }
}

/** A heading for the range: "1 – 14 Dec 2026", "28 Dec 2026 – 10 Jan 2027", or "December 2026" for a month. */
export function rangeLabel(range: TimelineRange, anchor: string): string {
  if (range.scale === 'month') {
    const parts = dayParts(`${anchor.slice(0, 7)}-01`)
    const long = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(
      new Date(toUtc(`${anchor.slice(0, 7)}-01`))
    )
    return `${long} ${parts.year}`
  }
  const first = dayParts(range.start)
  const last = dayParts(range.end)
  if (first.year !== last.year) {
    return `${first.day} ${first.month} ${first.year} – ${last.day} ${last.month} ${last.year}`
  }
  if (first.month !== last.month) return `${first.day} ${first.month} – ${last.day} ${last.month} ${last.year}`
  return `${first.day} – ${last.day} ${last.month} ${last.year}`
}
