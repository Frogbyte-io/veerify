/**
 * Stage 12H: meeting mode. Pure: the steps, the decision log's shape, how a decision reads, the progress and recap of a
 * meeting and when the next one is. Used by the meeting service, the meeting overlay, the Discord recap and the MCP
 * tools, so they agree.
 */
import {
  createSortSession,
  SORT_UP_FOR_GRABS,
  sortChanges,
  type SortPerson,
  type SortStart,
  type SortTask,
} from './task-sort-rounds'
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, type TaskPriority, type TaskStatus } from './tasks'

export const MEETING_STEPS = ['wins', 'stuck', 'unowned', 'new', 'missing', 'recap'] as const
export type MeetingStep = (typeof MEETING_STEPS)[number]

/** Steps that go through tasks card by card. */
export const MEETING_CARD_STEPS = ['stuck', 'unowned', 'new'] as const
export type MeetingCardStep = (typeof MEETING_CARD_STEPS)[number]

export const MEETING_STEP_INFO: Record<MeetingStep, { name: string; question?: string }> = {
  wins: { name: 'Done since last meeting' },
  stuck: { name: 'Stuck or slow', question: 'What happens next?' },
  unowned: { name: 'Ready, nobody on it', question: 'Who takes it?' },
  new: { name: 'New this week', question: 'Where does it go?' },
  missing: { name: 'Missing tasks' },
  recap: { name: 'Recap' },
}

/** Days in In progress / Review without a status change before a task counts as slow. */
export const MEETING_SLOW_DAYS = 7
/** "Since last meeting" without a previous one, and its longest reach. */
export const MEETING_DEFAULT_SINCE_DAYS = 7
export const MEETING_MAX_SINCE_DAYS = 31
/** An open meeting older than this is closed (without a recap) when the next one starts. */
export const MEETING_STALE_HOURS = 12
export const MEETING_NAME_MAX = 80
export const MEETING_LIMITS = { wins: 50, stuck: 30, unowned: 30, new: 100 } as const
export const MEETING_DEFAULTS = { weekday: 1, time: '09:00', timeZone: 'UTC' } as const
export const MEETING_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

export function defaultMeetingName(projectName: string): string {
  return `${projectName.trim() || 'Team'} weekly`.slice(0, MEETING_NAME_MAX)
}

/**
 * Why a task is on the Stuck step. `overdue` and `slow` exist today; Stage 12A adds `waiting` (with the reason and the
 * back-on date) and `blocked` (what it needs) through the agenda's `STUCK_PROVIDERS`.
 */
export type StuckReason = {
  kind: 'overdue' | 'slow' | 'waiting' | 'blocked'
  /** Date or timestamp the reason holds since (due date, status change, waiting start). */
  since?: string | null
  /** Extra words, e.g. the waiting reason or the keys it needs. */
  text?: string | null
}

export type MeetingAgenda = {
  wins: string[]
  stuck: { taskId: string; reasons: StuckReason[] }[]
  unowned: string[]
  new: string[]
}

/** The task fields a meeting changes. */
export type MeetingPatch = {
  status?: TaskStatus
  priority?: TaskPriority
  dueDate?: string | null
  assigneeIds?: string[]
}
export const MEETING_PATCH_FIELDS = ['status', 'priority', 'dueDate', 'assigneeIds'] as const

export const MEETING_NOTES = {
  on_track: 'still on track',
  not_now: 'not now',
  keep: 'stays in backlog',
} as const
export type MeetingNote = keyof typeof MEETING_NOTES

export const MEETING_DECISION_KINDS = ['note', 'change', 'sort', 'create'] as const
export type MeetingDecisionKind = (typeof MEETING_DECISION_KINDS)[number]

export type MeetingDecisionItem = {
  taskId: string
  key: string
  title: string
  /** What the changed fields held before; empty for a note or a created task. */
  before: MeetingPatch
  after: MeetingPatch
  /** The task's write time after this decision (Undo requires it unchanged). */
  updatedAt: string | null
  /** Reverted by Undo. */
  undone?: boolean
}

export type MeetingDecision = {
  id: string
  step: MeetingStep
  kind: MeetingDecisionKind
  note?: MeetingNote
  /** The decision in words, as the log and the recap show it. */
  text: string
  /** The person who took the task (one assignee after the change), else null ("Team"). */
  who: string | null
  items: MeetingDecisionItem[]
  byUserId: string | null
  at: string
  undoneAt: string | null
}

type Names = Map<string, string> | Record<string, string>

function nameOf(names: Names, id: string): string {
  const name = names instanceof Map ? names.get(id) : names[id]
  return name || 'someone'
}

function sameIds(a: string[] = [], b: string[] = []): boolean {
  return a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',')
}

/** The fields of `after` that differ from `before` (assignees compared as sets). */
export function changedFields(before: MeetingPatch, after: MeetingPatch): MeetingPatch {
  const out: MeetingPatch = {}
  if (after.status !== undefined && after.status !== before.status) out.status = after.status
  if (after.priority !== undefined && after.priority !== before.priority) out.priority = after.priority
  if (after.dueDate !== undefined && (after.dueDate ?? null) !== (before.dueDate ?? null)) out.dueDate = after.dueDate
  if (after.assigneeIds !== undefined && !sameIds(after.assigneeIds, before.assigneeIds)) {
    out.assigneeIds = [...after.assigneeIds]
  }
  return out
}

/** A change in words: "priority High, To do, Alex takes it". */
export function describePatch(after: MeetingPatch, names: Names = {}): string {
  const parts: string[] = []
  if (after.priority !== undefined) {
    parts.push(after.priority === 'none' ? 'no priority' : `priority ${TASK_PRIORITY_LABELS[after.priority]}`)
  }
  if (after.status !== undefined)
    parts.push(after.status === 'done' ? 'closed' : `to ${TASK_STATUS_LABELS[after.status]}`)
  if (after.dueDate !== undefined) parts.push(after.dueDate ? `due ${after.dueDate}` : 'no due date')
  if (after.assigneeIds !== undefined) {
    if (!after.assigneeIds.length) parts.push('up for grabs')
    else if (after.assigneeIds.length === 1) parts.push(`${nameOf(names, after.assigneeIds[0])} takes it`)
    else parts.push(`${after.assigneeIds.map((id) => nameOf(names, id)).join(' and ')} take it`)
  }
  return parts.join(', ')
}

export function describeItem(item: Pick<MeetingDecisionItem, 'key' | 'after'>, names: Names = {}): string {
  const change = describePatch(item.after, names)
  return change ? `${item.key}: ${change}` : item.key
}

/** The person a change hands the task to: its only assignee after the change. */
export function takerOf(after: MeetingPatch): string | null {
  return after.assigneeIds && after.assigneeIds.length === 1 ? after.assigneeIds[0] : null
}

/** The decision's line for the log. */
export function decisionText(decision: Pick<MeetingDecision, 'kind' | 'note' | 'items'>, names: Names = {}): string {
  const first = decision.items[0]
  switch (decision.kind) {
    case 'note':
      return first
        ? `${first.key}: ${MEETING_NOTES[decision.note ?? 'on_track']}`
        : MEETING_NOTES[decision.note ?? 'on_track']
    case 'create':
      return first ? `New ${first.key}: ${first.title}` : 'New task'
    case 'sort':
      return `Sorted ${decision.items.length} new ${decision.items.length === 1 ? 'task' : 'tasks'} on the board`
    case 'change':
      return first ? describeItem(first, names) : ''
  }
}

function itemLive(decision: MeetingDecision, item: MeetingDecisionItem): boolean {
  return !decision.undoneAt && !item.undone
}

/** Decisions still in effect (not undone), oldest first. */
export function liveDecisions(decisions: MeetingDecision[]): MeetingDecision[] {
  return decisions.filter((decision) => !decision.undoneAt && decision.items.some((item) => !item.undone))
}

/** Every card of the card steps, by step. */
export function agendaCards(agenda: MeetingAgenda): Record<MeetingCardStep, string[]> {
  return {
    stuck: agenda.stuck.map((entry) => entry.taskId),
    unowned: [...agenda.unowned],
    new: [...agenda.new],
  }
}

/** Cards with a live decision in their step, and all cards. */
export function meetingProgress(meeting: { agenda: MeetingAgenda; decisions: MeetingDecision[] }): {
  decided: number
  total: number
} {
  const cards = agendaCards(meeting.agenda)
  const decided = decidedCards(meeting.decisions)
  let count = 0
  let total = 0
  for (const step of MEETING_CARD_STEPS) {
    total += cards[step].length
    for (const id of cards[step]) if (decided[step].has(id)) count += 1
  }
  return { decided: count, total }
}

/** Per card step, the tasks that have a live decision there. */
export function decidedCards(decisions: MeetingDecision[]): Record<MeetingCardStep, Set<string>> {
  const out: Record<MeetingCardStep, Set<string>> = { stuck: new Set(), unowned: new Set(), new: new Set() }
  for (const decision of decisions) {
    if (!(MEETING_CARD_STEPS as readonly string[]).includes(decision.step)) continue
    for (const item of decision.items) {
      if (itemLive(decision, item)) out[decision.step as MeetingCardStep].add(item.taskId)
    }
  }
  return out
}

export type MeetingRecapGroup = { who: string | null; name: string; lines: string[] }
export type MeetingRecap = { groups: MeetingRecapGroup[]; wins: number; decisions: number; minutes: number }

/**
 * The recap: the live decisions' lines per person who took something (a sort is split per task), "Team" for the rest;
 * people by name, Team last.
 */
export function meetingRecap(
  meeting: {
    agenda: MeetingAgenda
    decisions: MeetingDecision[]
    startedAt: string | Date
    endedAt?: string | Date | null
  },
  names: Names = {},
  now: Date = new Date()
): MeetingRecap {
  const groups = new Map<string, MeetingRecapGroup>()
  const add = (who: string | null, line: string) => {
    const id = who ?? ''
    const group = groups.get(id) ?? { who, name: who ? nameOf(names, who) : 'Team', lines: [] }
    group.lines.push(line)
    groups.set(id, group)
  }
  const live = liveDecisions(meeting.decisions)
  for (const decision of live) {
    if (decision.kind === 'sort') {
      for (const item of decision.items)
        if (itemLive(decision, item)) add(takerOf(item.after), describeItem(item, names))
    } else {
      add(decision.who, decision.kind === 'change' ? decisionText(decision, names) : decision.text)
    }
  }
  const sorted = [...groups.values()].sort((a, b) => {
    if (!a.who !== !b.who) return a.who ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  const end = meeting.endedAt ? new Date(meeting.endedAt) : now
  const minutes = Math.max(1, Math.round((end.getTime() - new Date(meeting.startedAt).getTime()) / 60_000))
  return { groups: sorted, wins: meeting.agenda.wins.length, decisions: live.length, minutes }
}

/**
 * What a New-this-week card decides (priority, start, who), as the patch Sort in rounds would write for it. Fields left
 * out stay as they are.
 */
export function newCardPatch(
  task: SortTask,
  choice: { priority?: TaskPriority; start?: SortStart; who?: string },
  people: SortPerson[] = []
): MeetingPatch {
  const session = createSortSession([task.id])
  if (choice.priority) session.decisions.priority[task.id] = choice.priority
  if (choice.start) session.decisions.start[task.id] = choice.start
  if (choice.who) session.decisions.who[task.id] = choice.who
  const [change] = sortChanges(session, [task], people)
  return change ? { ...change.patch } : {}
}

export { SORT_UP_FOR_GRABS }

// ---------- when the meeting is ----------

export type MeetingSchedule = { weekday: number; time: string; timeZone: string }

function zoneParts(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  }
}

/** The calendar date `YYYY-MM-DD` of `instant` in `timeZone`. */
export function dateInZone(instant: Date, timeZone: string): string {
  const p = zoneParts(instant, timeZone)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** The instant of a wall time (`YYYY-MM-DD`, `HH:MM`) in `timeZone`. */
export function wallTimeToInstant(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, h, mi)
  let guess = wall
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(new Date(guess), timeZone)
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    guess = guess + (wall - shown)
  }
  return new Date(guess)
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/**
 * The next meeting time after `now` (a meeting that started up to two hours ago still counts, so the card says "now"
 * during the meeting).
 */
export function nextMeetingAt(schedule: MeetingSchedule, now: Date = new Date(), graceMs = 2 * 3_600_000): Date {
  const timeZone = isValidTimeZone(schedule.timeZone) ? schedule.timeZone : 'UTC'
  const today = dateInZone(now, timeZone)
  const base = Date.parse(`${today}T00:00:00.000Z`)
  for (let offset = -1; offset <= 8; offset++) {
    const date = new Date(base + offset * 86_400_000)
    if (date.getUTCDay() !== schedule.weekday) continue
    const at = wallTimeToInstant(date.toISOString().slice(0, 10), schedule.time, timeZone)
    if (at.getTime() > now.getTime() - graceMs) return at
  }
  // Unreachable: some day of the next eight matches.
  return now
}
