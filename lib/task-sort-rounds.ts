/**
 * Stage 12D: sorting new tasks in rounds (Priority, Start, Who, and Where when the project has areas, #287). Pure: the rounds and their columns, keyboard keys,
 * which cards a round shows, placing / undoing, the rule suggestions and the changes a finished sort makes. The sort
 * view (`TaskSortRounds`), the suggestion service and the MCP tool `sort_tasks` all use these, so they agree.
 */
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, type TaskPriority, type TaskStatus, type TaskType } from './tasks'

/** New tasks: created within this many days. */
export const SORT_WINDOW_DAYS = 14
/** Tasks per sort: the bulk limit, so Apply is one request. */
export const SORT_MAX_TASKS = 100

/** The rounds every sort has. */
export const SORT_ROUNDS = ['priority', 'start', 'who'] as const
/** Every round: Where (the task's area, Stage 12G) is added when the project has areas. */
export const SORT_ALL_ROUNDS = [...SORT_ROUNDS, 'where'] as const
export type SortRound = (typeof SORT_ALL_ROUNDS)[number]

/** The rounds of a sort in a project with (or without) areas. */
export function sortRoundsFor(hasAreas: boolean): readonly SortRound[] {
  return hasAreas ? SORT_ALL_ROUNDS : SORT_ROUNDS
}

export const SORT_STARTS = ['now', 'next', 'later', 'wontdo'] as const
export type SortStart = (typeof SORT_STARTS)[number]

/** The Who column that leaves a task to whoever takes it (no assignee). */
export const SORT_UP_FOR_GRABS = 'up_for_grabs'
/** The Where column that gives a task no area of its own (it follows its epic's, if any). */
export const SORT_NO_AREA = 'no_area'

export type SortColumn = { id: string; label: string; key: string | null; image?: string | null }

export const SORT_ROUND_INFO: Record<SortRound, { name: string; question: string }> = {
  priority: { name: 'Priority', question: 'How important is it?' },
  start: { name: 'Start', question: 'When do we start it?' },
  who: { name: 'Who', question: 'Who does it?' },
  where: { name: 'Where', question: 'Which part of the work is it?' },
}

/** Urgent first, None last: keys 1–5. */
export const PRIORITY_COLUMNS: SortColumn[] = [...TASK_PRIORITIES].reverse().map((priority, index) => ({
  id: priority,
  label: priority === 'none' ? 'None' : TASK_PRIORITY_LABELS[priority],
  key: String(index + 1),
}))

export const START_COLUMNS: SortColumn[] = [
  { id: 'now', label: 'Now', key: 'N' },
  { id: 'next', label: 'Next', key: 'X' },
  { id: 'later', label: 'Later', key: 'L' },
  { id: 'wontdo', label: 'Won’t do', key: 'W' },
]

/** Keys the Who round never gives a person: U is Up for grabs, Z is Undo. */
const RESERVED_WHO_KEYS = new Set(['U', 'Z'])

export type SortPerson = { userId: string; name: string; image?: string | null }

/** An area of the project (Where round), in lane order. */
export type SortArea = { id: string; name: string; color?: string | null }

export type SortTask = {
  id: string
  key: string
  title: string
  description?: string
  type: TaskType
  status: TaskStatus
  priority: TaskPriority
  dueDate: string | null
  assignees: { id: string; name: string; image?: string | null }[]
  epic?: { id: string; key?: string; title: string } | null
  /** The task's own area (null when it follows its epic's) and its effective area (Stage 12G). */
  areaId?: string | null
  area?: { id: string; name: string } | null
  createdAt: string
}

/**
 * One key per person: the first letter of the first name, else of the last name, else the name's next letters, else a
 * digit 1–9; U and Z are reserved. People beyond that get no key (drag or tap only).
 */
export function whoKeys(people: SortPerson[]): Map<string, string | null> {
  const used = new Set(RESERVED_WHO_KEYS)
  const keys = new Map<string, string | null>()
  for (const person of people) {
    const words = person.name.trim().split(/\s+/).filter(Boolean)
    // Only A–Z: a key has to be typeable on any layout (accents and other scripts fall through to digits).
    const letters = (s: string) => [...s.normalize('NFD').toUpperCase()].filter((ch) => /^[A-Z]$/.test(ch))
    const candidates = [
      ...(words[0] ? letters(words[0]).slice(0, 1) : []),
      ...(words.length > 1 ? letters(words[words.length - 1]!).slice(0, 1) : []),
      ...letters(words.join('')),
      ...'123456789',
    ]
    const key = candidates.find((ch) => !used.has(ch)) ?? null
    if (key) used.add(key)
    keys.set(person.userId, key)
  }
  return keys
}

/** The Who round's columns: each person (with their key), then Up for grabs (U). */
export function whoColumns(people: SortPerson[]): SortColumn[] {
  const keys = whoKeys(people)
  return [
    ...people.map((person) => ({
      id: person.userId,
      label: person.name,
      key: keys.get(person.userId) ?? null,
      image: person.image ?? null,
    })),
    { id: SORT_UP_FOR_GRABS, label: 'Up for grabs', key: 'U' },
  ]
}

/** The Where round's columns: the areas in lane order (keys 1–9), then No area (0). */
export function whereColumns(areas: SortArea[]): SortColumn[] {
  return [
    ...areas.map((area, index) => ({ id: area.id, label: area.name, key: index < 9 ? String(index + 1) : null })),
    { id: SORT_NO_AREA, label: 'No area', key: '0' },
  ]
}

export function roundColumns(round: SortRound, people: SortPerson[], areas: SortArea[] = []): SortColumn[] {
  if (round === 'priority') return PRIORITY_COLUMNS
  if (round === 'start') return START_COLUMNS
  if (round === 'where') return whereColumns(areas)
  return whoColumns(people)
}

/** The column a pressed key places a card in (any case), or null. */
export function columnForKey(columns: SortColumn[], key: string): SortColumn | null {
  if (key.length !== 1) return null
  const upper = key.toUpperCase()
  return columns.find((column) => column.key === upper) ?? null
}

export type SortDecisions = {
  priority: Record<string, TaskPriority>
  start: Record<string, SortStart>
  who: Record<string, string>
  /** Area id, or `SORT_NO_AREA`. */
  where: Record<string, string>
}

export type SortSession = {
  taskIds: string[]
  /** The rounds of this sort, in order (`sortRoundsFor`). */
  rounds: readonly SortRound[]
  /** Index into `rounds`. */
  round: number
  decisions: SortDecisions
  /** Every drop, newest last: the round, the task and what it had before (absent: unsorted). */
  undo: { round: SortRound; taskId: string; previous?: string }[]
  selected: string | null
  /** The review list is shown. */
  finished: boolean
}

export function createSortSession(taskIds: string[], rounds: readonly SortRound[] = SORT_ROUNDS): SortSession {
  const session: SortSession = {
    taskIds: [...taskIds],
    rounds: [...rounds],
    round: 0,
    decisions: { priority: {}, start: {}, who: {}, where: {} },
    undo: [],
    selected: null,
    finished: false,
  }
  return { ...session, selected: unsortedIds(session)[0] ?? null }
}

export function currentRound(session: SortSession): SortRound {
  return session.rounds[session.round] ?? 'priority'
}

const PRIORITY_RANK: Record<TaskPriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 }

/**
 * The cards a round shows: every task for Priority and Start; Who leaves out Won't do and Later, Where leaves out
 * Won't do. After the first round they are ordered by the priority chosen (stable otherwise).
 */
export function roundTaskIds(session: SortSession, round: SortRound = currentRound(session)): string[] {
  const { start, priority } = session.decisions
  let ids = session.taskIds
  if (round === 'who') ids = ids.filter((id) => start[id] !== 'wontdo' && start[id] !== 'later')
  if (round === 'where') ids = ids.filter((id) => start[id] !== 'wontdo')
  if (round !== 'priority') {
    const rank = (id: string) => (priority[id] ? PRIORITY_RANK[priority[id]!] : 5)
    ids = ids
      .map((id, index) => ({ id, index }))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index)
      .map((entry) => entry.id)
  }
  return ids
}

export function unsortedIds(session: SortSession, round: SortRound = currentRound(session)): string[] {
  const decided = session.decisions[round] as Record<string, string>
  return roundTaskIds(session, round).filter((id) => !decided[id])
}

/** `{ sorted, total }` of a round, for its chip. */
export function roundProgress(session: SortSession, round: SortRound) {
  const ids = roundTaskIds(session, round)
  const decided = session.decisions[round] as Record<string, string>
  return { sorted: ids.filter((id) => decided[id]).length, total: ids.length }
}

function withDecision(decisions: SortDecisions, round: SortRound, taskId: string, value: string | undefined) {
  const next = Object.fromEntries(
    Object.entries(decisions[round] as Record<string, string>).filter(([id]) => id !== taskId)
  )
  if (value !== undefined) next[taskId] = value
  return { ...decisions, [round]: next } as SortDecisions
}

/**
 * Places a card of the current round in a column (one of `columnIds`); the next unsorted card is selected. Unknown
 * cards or columns leave the session as it was.
 */
export function placeCard(session: SortSession, taskId: string, columnId: string, columnIds: string[]): SortSession {
  const round = currentRound(session)
  if (session.finished || !columnIds.includes(columnId) || !roundTaskIds(session, round).includes(taskId)) {
    return session
  }
  const previous = (session.decisions[round] as Record<string, string>)[taskId]
  if (previous === columnId) return session
  const next: SortSession = {
    ...session,
    decisions: withDecision(session.decisions, round, taskId, columnId),
    undo: [...session.undo, { round, taskId, ...(previous ? { previous } : {}) }],
  }
  return { ...next, selected: unsortedIds(next)[0] ?? null }
}

/** Places many cards at once (Accept suggestions); one undo step per card. */
export function placeCards(
  session: SortSession,
  placements: { taskId: string; columnId: string }[],
  columnIds: string[]
): SortSession {
  return placements.reduce((acc, p) => placeCard(acc, p.taskId, p.columnId, columnIds), session)
}

/** Undoes the last drop: back to its round, its card selected. */
export function undoLast(session: SortSession): SortSession {
  const last = session.undo[session.undo.length - 1]
  if (!last) return session
  return {
    ...session,
    round: Math.max(0, session.rounds.indexOf(last.round)),
    decisions: withDecision(session.decisions, last.round, last.taskId, last.previous),
    undo: session.undo.slice(0, -1),
    selected: last.taskId,
    finished: false,
  }
}

/** ↑ / ↓: the previous or next card among the unsorted ones (all cards of the round when none is left). */
export function stepSelection(session: SortSession, direction: 1 | -1): SortSession {
  const left = unsortedIds(session)
  const list = left.length ? left : roundTaskIds(session)
  if (!list.length) return session
  const index = session.selected ? list.indexOf(session.selected) : -1
  const nextIndex =
    index < 0 ? (direction === 1 ? 0 : list.length - 1) : (index + direction + list.length) % list.length
  return { ...session, selected: list[nextIndex] ?? null }
}

export function goToRound(session: SortSession, round: number): SortSession {
  const index = Math.max(0, Math.min(session.rounds.length - 1, round))
  const next = { ...session, round: index, finished: false }
  return { ...next, selected: unsortedIds(next)[0] ?? roundTaskIds(next)[0] ?? null }
}

/** Next round, or the review list after the last one. */
export function advance(session: SortSession): SortSession {
  if (session.round >= session.rounds.length - 1) return { ...session, finished: true }
  return goToRound(session, session.round + 1)
}

export type SortPatch = { priority?: TaskPriority; status?: TaskStatus; assigneeIds?: string[]; areaId?: string | null }

export type SortChange = {
  taskId: string
  key: string
  title: string
  patch: SortPatch
  /** The changes in words, e.g. ["priority High", "To do (now)", "assign Alex"]. */
  parts: string[]
  start?: SortStart
}

function startPatch(status: TaskStatus, start: SortStart): { status?: TaskStatus; text: string } {
  if (start === 'wontdo') return status === 'done' ? { text: '' } : { status: 'done', text: 'close as won’t do' }
  if (start === 'later') return status === 'todo' ? { status: 'backlog', text: 'to Backlog (later)' } : { text: '' }
  const text = `To do (${start})`
  return status === 'backlog' ? { status: 'todo', text } : { text: '' }
}

/**
 * What a sort changes, task by task, against the tasks as they are now (decisions that change nothing are left out).
 * Ordered Now, Next, then the rest, so in To do (a status change lands at the end of the column) Now sits above Next.
 */
export function sortChanges(
  session: SortSession,
  tasks: SortTask[],
  people: SortPerson[] = [],
  areas: SortArea[] = []
): SortChange[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const nameOf = new Map(people.map((person) => [person.userId, person.name]))
  const areaName = new Map(areas.map((area) => [area.id, area.name]))
  const { priority, start, who } = session.decisions
  const where = session.decisions.where ?? {}
  const changes: SortChange[] = []
  for (const id of session.taskIds) {
    const task = byId.get(id)
    if (!task) continue
    const patch: SortPatch = {}
    const parts: string[] = []
    const chosenPriority = priority[id]
    if (chosenPriority && chosenPriority !== task.priority) {
      patch.priority = chosenPriority
      parts.push(chosenPriority === 'none' ? 'no priority' : `priority ${TASK_PRIORITY_LABELS[chosenPriority]}`)
    }
    const chosenStart = start[id]
    if (chosenStart) {
      const result = startPatch(task.status, chosenStart)
      if (result.status) patch.status = result.status
      if (result.text) parts.push(result.text)
    }
    // Who only counts for cards the Who round shows.
    const chosenWho = chosenStart === 'wontdo' || chosenStart === 'later' ? undefined : who[id]
    if (chosenWho) {
      const current = task.assignees.map((a) => a.id)
      if (chosenWho === SORT_UP_FOR_GRABS) {
        if (current.length) {
          patch.assigneeIds = []
          parts.push('up for grabs')
        }
      } else if (!(current.length === 1 && current[0] === chosenWho)) {
        patch.assigneeIds = [chosenWho]
        parts.push(`assign ${nameOf.get(chosenWho) ?? 'someone'}`)
      }
    }
    // Where only counts for cards the Where round shows, and only an area the task does not have already.
    const chosenWhere = chosenStart === 'wontdo' ? undefined : where[id]
    if (chosenWhere === SORT_NO_AREA) {
      if (task.areaId) {
        patch.areaId = null
        parts.push('no own area')
      }
    } else if (chosenWhere && chosenWhere !== task.area?.id) {
      patch.areaId = chosenWhere
      parts.push(`area ${areaName.get(chosenWhere) ?? 'chosen'}`)
    }
    if (Object.keys(patch).length) {
      changes.push({
        taskId: id,
        key: task.key,
        title: task.title,
        patch,
        parts,
        ...(chosenStart ? { start: chosenStart } : {}),
      })
    }
  }
  const order = (change: SortChange) => (change.start === 'now' ? 0 : change.start === 'next' ? 1 : 2)
  return changes
    .map((change, index) => ({ change, index }))
    .sort((a, b) => order(a.change) - order(b.change) || a.index - b.index)
    .map((entry) => entry.change)
}

/**
 * Tasks the sort placed in at least one round that it does not change (None, no move, Up for grabs while nobody is
 * assigned). Applying marks them as sorted (`POST …/sort/reviewed`), so they do not come back in the next sort.
 * Cards left unsorted in every round stay new.
 */
export function sortReviewedIds(session: SortSession, tasks: SortTask[], changes: SortChange[]): string[] {
  const known = new Set(tasks.map((task) => task.id))
  const changed = new Set(changes.map((change) => change.taskId))
  const { priority, start, who } = session.decisions
  const where = session.decisions.where ?? {}
  return session.taskIds.filter(
    (id) => known.has(id) && !changed.has(id) && Boolean(priority[id] || start[id] || who[id] || where[id])
  )
}

/** The `POST /api/tasks/bulk` body for the changes (all tasks of one project). */
export function sortBulkBody(projectId: string, changes: SortChange[]) {
  return {
    action: 'update' as const,
    items: changes.map((change) => ({ projectId, taskId: change.taskId, patch: change.patch })),
  }
}

export type SortSuggestion = { taskId: string; column: string; reason: string }

/** Who did similar work: the most assigned person per epic and per task type in the project lately. */
export type SortOwnerHints = {
  byEpic: Record<string, string>
  byType: Partial<Record<TaskType, string>>
}

const URGENT_WORDS = /\b(security|vulnerab\w*|data loss|leak\w*|outage)\b/i
const HIGH_WORDS = /\b(crash\w*|broken|down|fails?|failing|error\w*|freez\w*|frozen|not (?:loading|working))\b/i

function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

const TYPE_PLURAL: Record<TaskType, string> = { bug: 'bugs', story: 'stories', task: 'tasks' }

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Where: the area the task has (kept), else an area named in its title or description, else No area. */
function whereRule(task: SortTask, areas: SortArea[]): { column: string; reason: string } {
  if (task.area && areas.some((area) => area.id === task.area!.id))
    return { column: task.area.id, reason: 'Already set' }
  const text = `${task.title}\n${task.description ?? ''}`
  const named = areas.find((area) =>
    new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(area.name)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
  )
  if (named) return { column: named.id, reason: `Mentions ${named.name}` }
  return { column: SORT_NO_AREA, reason: 'No area fits clearly' }
}

/**
 * The rules Suggest uses without an AI key (and for any card the AI leaves out): keywords, type and due date for
 * Priority; the chosen priority for Start; who worked on the epic or the type lately for Who.
 */
export function ruleSuggestion(
  round: SortRound,
  task: SortTask,
  context: {
    today: string
    priority?: TaskPriority
    owners?: SortOwnerHints
    people?: SortPerson[]
    areas?: SortArea[]
  }
): { column: string; reason: string } {
  if (round === 'where') return whereRule(task, context.areas ?? [])
  if (round === 'priority') {
    // A priority set already is kept: Accept never overwrites it.
    if (task.priority !== 'none') return { column: task.priority, reason: 'Already set' }
    const text = `${task.title}\n${task.description ?? ''}`
    if (URGENT_WORDS.test(text)) return { column: 'urgent', reason: 'Security or data at risk' }
    if (task.type === 'bug' || HIGH_WORDS.test(text)) return { column: 'high', reason: 'Users run into it' }
    if (task.dueDate) {
      const days = daysUntil(task.dueDate, context.today)
      if (days < 0) return { column: 'high', reason: 'Overdue' }
      if (days <= 7) return { column: 'high', reason: 'Due soon' }
      if (days <= 30) return { column: 'medium', reason: 'Due this month' }
    }
    if (task.type === 'story') return { column: 'medium', reason: 'A feature someone asked for' }
    return { column: 'low', reason: 'No deadline or user impact found' }
  }
  if (round === 'start') {
    const priority = context.priority ?? task.priority
    if (priority === 'urgent' || priority === 'high') {
      return { column: 'now', reason: `${TASK_PRIORITY_LABELS[priority]} priority` }
    }
    if (priority === 'medium') return { column: 'next', reason: 'Medium priority' }
    if (priority === 'low') return { column: 'later', reason: 'Low priority' }
    return { column: 'next', reason: 'No priority chosen' }
  }
  const known = new Set((context.people ?? []).map((person) => person.userId))
  // Someone on it already stays on it: Accept never unassigns.
  const current = task.assignees.find((a) => known.has(a.id))
  if (current) return { column: current.id, reason: 'Already assigned' }
  const owners = context.owners
  const epicOwner = task.epic && owners?.byEpic[task.epic.id]
  if (epicOwner && known.has(epicOwner)) return { column: epicOwner, reason: `Works on ${task.epic!.title}` }
  const typeOwner = owners?.byType[task.type]
  if (typeOwner && known.has(typeOwner)) return { column: typeOwner, reason: `Did similar ${TYPE_PLURAL[task.type]}` }
  return { column: SORT_UP_FOR_GRABS, reason: 'Nobody stands out' }
}
