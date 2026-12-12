/**
 * Suggested for you (Stage 12E): the pure rules. The server gathers the candidates (`server/services/tasks/
 * suggestions.ts`); this decides which ones show, in what order, why, and the reason key "Not now" remembers. Shared
 * so the wording is the same in the app and over MCP.
 */
import { addDays } from '~/lib/task-timeline'

export const SUGGESTION_KINDS = ['waited_on', 'back', 'due', 'grab'] as const
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number]

/** At most this many suggestions show. */
export const SUGGESTIONS_MAX = 6
/** At most this many unowned tasks among them. */
export const GRAB_SUGGESTIONS_MAX = 3
/** Waiting tasks coming back within this many days. */
export const BACK_WITHIN_DAYS = 7
/** Your not-started tasks due within this many days (overdue too). */
export const DUE_WITHIN_DAYS = 5
export const REASON_KEY_MAX = 100

export type SuggestionAction = 'today' | 'take'

/** A task as the rules need it. */
export type SuggestionTask = {
  id: string
  key: string
  status: string
  dueDate: string | null
  readiness: string | null
  waiting: { reason: string | null; until: string | null } | null
}

export type SuggestionCandidate<T extends SuggestionTask = SuggestionTask> =
  | { kind: 'waited_on'; task: T; people: string[]; unlocks: { id: string; key: string }[] }
  | { kind: 'back'; task: T }
  | { kind: 'due'; task: T }
  | { kind: 'grab'; task: T; projectName: string; unlocks: number }

export type Suggestion<T extends SuggestionTask = SuggestionTask> = {
  task: T
  kind: SuggestionKind
  reason: string
  /** What "Not now" stores: the suggestion comes back when this changes. */
  reasonKey: string
  action: SuggestionAction
}

/** `Dec 14` for a calendar date (no time zone involved). */
export function shortDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return date
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** A short, stable fingerprint of the details (FNV-1a, 32 bits, hex): no crypto needed, works on both sides. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || 'Someone'
}

/** Why, and the reason key, for one candidate. */
export function describeSuggestion(candidate: SuggestionCandidate, today: string): Omit<Suggestion, 'task'> {
  switch (candidate.kind) {
    case 'waited_on': {
      const who = candidate.people.length ? firstName(candidate.people[0]!) : 'Someone'
      const more = candidate.people.length > 1 ? ` and ${candidate.people.length - 1} more` : ''
      const ids = candidate.unlocks.map((ref) => ref.id).sort()
      return {
        kind: 'waited_on',
        reason: `${who}${more} ${candidate.people.length > 1 ? 'are' : 'is'} waiting on this · unlocks ${candidate.unlocks.map((ref) => ref.key).join(', ')}`,
        reasonKey: `waited_on:${fingerprint(ids.join(','))}`,
        action: 'today',
      }
    }
    case 'back': {
      const until = candidate.task.waiting?.until ?? ''
      const why = candidate.task.waiting?.reason ? `: ${candidate.task.waiting.reason}` : ''
      const when = until <= today ? 'today' : shortDate(until)
      return { kind: 'back', reason: `Back from Waiting ${when}${why}`, reasonKey: `back:${until}`, action: 'today' }
    }
    case 'due': {
      const due = candidate.task.dueDate ?? ''
      const reason =
        due < today
          ? `Overdue since ${shortDate(due)} and not started`
          : due === today
            ? 'Due today and not started'
            : `Due ${shortDate(due)} and not started`
      return { kind: 'due', reason, reasonKey: `due:${due}`, action: 'today' }
    }
    case 'grab': {
      const unlocks = candidate.unlocks ? ` · unlocks ${candidate.unlocks}` : ''
      return {
        kind: 'grab',
        reason: `Nobody on it · ready · ${candidate.projectName}${unlocks}`,
        reasonKey: 'grab',
        action: 'take',
      }
    }
  }
}

/** Whether a task of yours fits "back from Waiting": Waiting with a back-on date within 7 days. */
export function isBackSoon(task: SuggestionTask, today: string): boolean {
  const until = task.waiting?.until
  return task.status === 'waiting' && Boolean(until) && until! <= addDays(today, BACK_WITHIN_DAYS)
}

/** Whether a task of yours fits "due and not started": To do or Backlog, not blocked, due within 5 days or overdue. */
export function isDueNotStarted(task: SuggestionTask, today: string): boolean {
  if (task.status !== 'todo' && task.status !== 'backlog') return false
  if (task.readiness === 'blocked' || !task.dueDate) return false
  return task.dueDate <= addDays(today, DUE_WITHIN_DAYS)
}

/**
 * The suggestions to show: candidates in the given order (waited on, back, due, grab), each task once, without
 * today's picks and without those dismissed with the same reason key; at most 3 unowned, at most 6 in all.
 */
export function pickSuggestions<T extends SuggestionTask>(
  candidates: SuggestionCandidate<T>[],
  options: { today: string; picked: ReadonlySet<string>; dismissed: ReadonlyMap<string, string> }
): Suggestion<T>[] {
  const out: Suggestion<T>[] = []
  const seen = new Set<string>()
  let grabs = 0
  const order = (kind: SuggestionKind) => SUGGESTION_KINDS.indexOf(kind)
  const sorted = [...candidates].sort((a, b) => order(a.kind) - order(b.kind))
  for (const candidate of sorted) {
    if (out.length >= SUGGESTIONS_MAX) break
    const id = candidate.task.id
    if (seen.has(id) || options.picked.has(id)) continue
    if (candidate.kind === 'grab' && grabs >= GRAB_SUGGESTIONS_MAX) continue
    const described = describeSuggestion(candidate, options.today)
    // A task's first reason decides: dismissed with it, the task stays hidden until that reason changes.
    seen.add(id)
    if (options.dismissed.get(id) === described.reasonKey) continue
    if (candidate.kind === 'grab') grabs += 1
    out.push({ task: candidate.task, ...described })
  }
  return out
}
