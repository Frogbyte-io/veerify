/**
 * My focus (Stage 12E): the default view of My tasks, grouped by what to do next. Pure, so the page and the tests
 * agree. Suggested for you is its own list (`lib/task-suggestions.ts`) shown between Blocked and Backlog.
 */
import { isOpenStatus } from '~/lib/task-dependencies'
import { addDays } from '~/lib/task-timeline'

export type FocusTask = {
  id: string
  status: string
  dueDate: string | null
  readiness: string | null
  unlocks?: { status: string }[]
  completedAt?: string | null
}

export const FOCUS_GROUP_IDS = ['today', 'now', 'ready', 'waiting', 'blocked', 'backlog', 'done'] as const
export type FocusGroupId = (typeof FOCUS_GROUP_IDS)[number]

export type FocusGroup<T> = {
  id: FocusGroupId
  label: string
  hint: string
  tasks: T[]
  /** What an empty group says (only Now shows while empty). */
  empty?: string
}

/** Days counted as "this week" for Done and due. */
export const FOCUS_WEEK_DAYS = 7

/** Open tasks this task unlocks. */
export function openUnlocks(task: FocusTask): number {
  return (task.unlocks ?? []).filter((ref) => isOpenStatus(ref.status)).length
}

/** Ready to start: by due date (none last), then what it unlocks. */
export function orderReady<T extends FocusTask>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => {
    if (a.dueDate !== b.dueDate) {
      if (!a.dueDate) return 1
      if (!b.dueDate) return -1
      return a.dueDate < b.dueDate ? -1 : 1
    }
    return openUnlocks(b) - openUnlocks(a)
  })
}

/** Where an open task goes (null: Done, shown only in Done this week). */
export function focusGroupOf(task: FocusTask): Exclude<FocusGroupId, 'today' | 'done'> | null {
  if (task.status === 'done') return null
  if (task.status === 'in_progress' || task.status === 'review') return 'now'
  if (task.status === 'waiting') return 'waiting'
  if (task.readiness === 'blocked') return 'blocked'
  if (task.readiness === 'ready') return 'ready'
  return 'backlog'
}

/** "2 of 3 done" for Today. */
export function todayProgress(picks: readonly FocusTask[]): { done: number; total: number } {
  return { done: picks.filter((task) => task.status === 'done').length, total: picks.length }
}

/**
 * The groups of My focus: today's picks first (only there), then open tasks by state, then Done this week. Empty
 * groups are left out except Now, which says what to do instead.
 */
export function focusGroups<T extends FocusTask>(
  tasks: readonly T[],
  options: { picks?: readonly T[]; doneThisWeek?: readonly T[] } = {}
): FocusGroup<T>[] {
  const picks = options.picks ?? []
  const picked = new Set(picks.map((task) => task.id))
  const by: Record<string, T[]> = { now: [], ready: [], waiting: [], blocked: [], backlog: [] }
  for (const task of tasks) {
    if (picked.has(task.id)) continue
    const group = focusGroupOf(task)
    if (group) by[group]!.push(task)
  }
  const done = (options.doneThisWeek ?? []).filter((task) => !picked.has(task.id))
  const progress = todayProgress(picks)
  // A picked task shows only in Today, so Now says where the started ones went instead of "nothing in progress".
  const startedToday = picks.filter((task) => focusGroupOf(task) === 'now').length
  const groups: FocusGroup<T>[] = [
    {
      id: 'today',
      label: 'Today',
      hint: `${progress.done} of ${progress.total} done · what's left moves back tomorrow`,
      tasks: [...picks],
    },
    {
      id: 'now',
      label: 'Now',
      hint: startedToday && by.now!.length ? `In progress · ${startedToday} more on Today` : 'In progress',
      tasks: by.now!,
      empty: nowEmptyText(startedToday, by.ready!.length),
    },
    {
      id: 'ready',
      label: 'Ready to start',
      hint: 'Nothing in the way · sorted by due date, then what it unlocks',
      tasks: orderReady(by.ready!),
    },
    { id: 'waiting', label: 'Waiting', hint: 'Comes back by itself on the date', tasks: by.waiting! },
    { id: 'blocked', label: 'Blocked', hint: 'Waiting for other tasks', tasks: by.blocked! },
    { id: 'backlog', label: 'Backlog', hint: '', tasks: by.backlog! },
    { id: 'done', label: 'Done this week', hint: '', tasks: done },
  ]
  return groups.filter((group) => group.tasks.length > 0 || group.id === 'now')
}

/** Now's empty text: the started tasks are on Today, or nothing is started (and where to pick one, if anywhere). */
export function nowEmptyText(startedToday: number, ready: number): string {
  if (startedToday === 1) return 'The task in progress is on Today.'
  if (startedToday > 1) return `The ${startedToday} tasks in progress are on Today.`
  return ready ? 'Nothing in progress. Pick one from Ready.' : 'Nothing in progress.'
}

/**
 * Suggestions My focus shows: each task once, so a task already in one of its groups (Today, Now, Ready, Waiting,
 * Blocked, Backlog, Done) is not suggested again below it.
 */
export function focusSuggestions<S extends { task: { id: string } }>(
  suggestions: readonly S[],
  groups: readonly FocusGroup<{ id: string }>[]
): S[] {
  const shown = new Set(groups.flatMap((group) => group.tasks.map((task) => task.id)))
  return suggestions.filter((item) => !shown.has(item.task.id))
}

export type FocusSummary = { inProgress: number; ready: number; waiting: number; blocked: number; dueThisWeek: number }

/**
 * The summary line: counts over every open task of yours, picks included (a picked task in progress counts as in
 * progress, though it shows under Today); due this week = open and due within 7 days.
 */
export function focusSummary(tasks: readonly FocusTask[], today: string): FocusSummary {
  const weekEnd = addDays(today, FOCUS_WEEK_DAYS - 1)
  const summary: FocusSummary = { inProgress: 0, ready: 0, waiting: 0, blocked: 0, dueThisWeek: 0 }
  for (const task of tasks) {
    const group = focusGroupOf(task)
    if (!group) continue
    if (group === 'now') summary.inProgress += 1
    else if (group === 'ready') summary.ready += 1
    else if (group === 'waiting') summary.waiting += 1
    else if (group === 'blocked') summary.blocked += 1
    if (task.dueDate && task.dueDate <= weekEnd) summary.dueThisWeek += 1
  }
  return summary
}

/** First day of "Done this week" (`completedFrom`): the last 7 days including today. */
export function doneWeekStart(today: string): string {
  return addDays(today, -(FOCUS_WEEK_DAYS - 1))
}

export type PlanDayTask = FocusTask & { key: string }
export type PlanDaySection<T> = { id: string; label: string; items: { task: T; why: string }[] }

/**
 * Plan my day's candidates, each task once: today's open picks (so they can be unticked, whatever their state), then
 * In progress, Due this week, Suggested, Ready (top 6 by unlocks). `suggested` are the suggestions' tasks with their
 * reasons.
 */
export function planDaySections<T extends PlanDayTask>(
  tasks: readonly T[],
  suggested: readonly { task: T; reason: string }[],
  today: string,
  formatDate: (date: string) => string = (date) => date,
  picks: readonly T[] = []
): PlanDaySection<T>[] {
  const seen = new Set<string>()
  const take = (items: { task: T; why: string }[]) =>
    items.filter(({ task }) => !seen.has(task.id) && Boolean(seen.add(task.id)))
  const open = tasks.filter((task) => isOpenStatus(task.status))
  const weekEnd = addDays(today, FOCUS_WEEK_DAYS - 1)
  const sections: PlanDaySection<T>[] = [
    {
      id: 'today',
      label: 'On today',
      items: take(picks.filter((task) => isOpenStatus(task.status)).map((task) => ({ task, why: 'Picked' }))),
    },
    {
      id: 'progress',
      label: 'In progress',
      items: take(open.filter((task) => focusGroupOf(task) === 'now').map((task) => ({ task, why: 'Started' }))),
    },
    {
      id: 'due',
      label: 'Due this week',
      items: take(
        open
          .filter((task) => task.dueDate && task.dueDate <= weekEnd)
          .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : a.dueDate! > b.dueDate! ? 1 : 0))
          .map((task) => ({
            task,
            why: `${task.dueDate! < today ? 'Overdue' : 'Due'} ${formatDate(task.dueDate!)}`,
          }))
      ),
    },
    { id: 'suggested', label: 'Suggested', items: take(suggested.map(({ task, reason }) => ({ task, why: reason }))) },
    {
      id: 'ready',
      label: 'Ready',
      items: take(
        [...open.filter((task) => task.readiness === 'ready')]
          .sort((a, b) => openUnlocks(b) - openUnlocks(a))
          .map((task) => ({
            task,
            why: openUnlocks(task) ? `Unlocks ${openUnlocks(task)}` : 'Nothing in the way',
          }))
      ).slice(0, 6),
    },
  ]
  return sections.filter((section) => section.items.length > 0)
}

/** What Plan my day opens with: today's open picks, else the first 3 candidates. */
export function planDayPreselect<T extends PlanDayTask>(
  sections: readonly PlanDaySection<T>[],
  picks: readonly T[]
): string[] {
  const openPicks = picks.filter((task) => isOpenStatus(task.status)).map((task) => task.id)
  if (picks.length) return openPicks
  return sections.flatMap((section) => section.items.map(({ task }) => task.id)).slice(0, 3)
}
