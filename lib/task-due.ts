/**
 * Due dates of tasks seen from a viewer's calendar date `today` (`YYYY-MM-DD`, from `todayInZone()`): the buckets
 * My tasks groups by, the `due` filter of every task list, and how a due date is shown. Shared by the server (which
 * filters lists with `dueRange`) and the pages, so a filter and a group always agree.
 */
import { addDays } from '~/lib/task-timeline'

/** `past` is a Done task due before today: never overdue, and not offered as a filter. */
export const DUE_BUCKETS = ['overdue', 'today', 'next7', 'later', 'past', 'none'] as const
export type DueBucket = (typeof DUE_BUCKETS)[number]

export const DUE_FILTERS = ['overdue', 'today', 'next7', 'later', 'none'] as const
export type DueFilter = (typeof DUE_FILTERS)[number]

export const DUE_LABELS: Record<DueBucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  next7: 'Next 7 days',
  later: 'Later',
  past: 'Earlier',
  none: 'No due date',
}

/** The `due` filter's choices, as the filter selects show them. */
export const DUE_FILTER_OPTIONS: { value: DueFilter; label: string }[] = [
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Due today' },
  { value: 'next7', label: 'Due in the next 7 days' },
  { value: 'later', label: 'Due later' },
  { value: 'none', label: 'No due date' },
]

/** "Next 7 days" ends this many days after today. */
const NEXT_DAYS = 7

type DueTask = { dueDate: string | null; status: string }

export function isDueFilter(value: unknown): value is DueFilter {
  return typeof value === 'string' && (DUE_FILTERS as readonly string[]).includes(value)
}

export function dueBucket(task: DueTask, today: string): DueBucket {
  const due = task.dueDate
  if (!due) return 'none'
  if (due < today) return task.status === 'done' ? 'past' : 'overdue'
  if (due === today) return 'today'
  return due <= addDays(today, NEXT_DAYS) ? 'next7' : 'later'
}

/** How a due date is highlighted: red when overdue, amber when due today. */
export function dueTone(task: DueTask, today: string): 'overdue' | 'today' | null {
  const bucket = dueBucket(task, today)
  return bucket === 'overdue' || bucket === 'today' ? bucket : null
}

/**
 * A filter as inclusive calendar bounds on `due_date`: `open` also leaves Done tasks out, `none` asks for tasks
 * without a due date.
 */
export type DueRange = { from?: string; to?: string; open?: true; none?: true }

export function dueRange(filter: DueFilter, today: string): DueRange {
  switch (filter) {
    case 'overdue':
      return { to: addDays(today, -1), open: true }
    case 'today':
      return { from: today, to: today }
    case 'next7':
      return { from: addDays(today, 1), to: addDays(today, NEXT_DAYS) }
    case 'later':
      return { from: addDays(today, NEXT_DAYS + 1) }
    default:
      return { none: true }
  }
}

/** Soonest first; tasks without a due date always last; ties by number. */
export function sortByDue<T extends { dueDate?: string | null; number: number }>(
  tasks: readonly T[],
  direction: 'asc' | 'desc' = 'asc'
): T[] {
  const sign = direction === 'desc' ? -1 : 1
  return [...tasks].sort((a, b) => {
    const left = a.dueDate || ''
    const right = b.dueDate || ''
    if (!left || !right) return left === right ? a.number - b.number : left ? -1 : 1
    return (left < right ? -1 : left > right ? 1 : 0) * sign || a.number - b.number
  })
}

const GROUP_ORDER: DueBucket[] = ['overdue', 'today', 'next7', 'later', 'past', 'none']

/** Tasks by due bucket in `GROUP_ORDER`, each sorted by due date; empty groups are left out. */
export function groupTasksByDue<T extends DueTask & { number: number }>(
  tasks: readonly T[],
  today: string
): { id: DueBucket; label: string; tasks: T[] }[] {
  return GROUP_ORDER.map((id) => ({
    id,
    label: DUE_LABELS[id],
    tasks: sortByDue(tasks.filter((task) => dueBucket(task, today) === id)),
  })).filter((group) => group.tasks.length > 0)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "9 Dec", or "9 Jan 2027" outside the year of `today`; '' without a date. */
export function formatDueDate(date: string | null, today: string): string {
  if (!date) return ''
  const [year, month, day] = date.split('-')
  const label = `${Number(day)} ${MONTHS[Number(month) - 1]}`
  return year === today.slice(0, 4) ? label : `${label} ${year}`
}
