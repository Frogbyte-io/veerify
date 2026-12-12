import { describeChecklistChange } from '~/lib/task-checklist'
import { describeRecurrence, parseRecurrence, sameRecurrence } from '~/lib/task-recurrence'
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from '~/lib/tasks'

/** What the task activity log records (`task_activity.kind`). */
export const TASK_ACTIVITY_KINDS = [
  'created',
  'status_changed',
  'assignees_changed',
  'priority_changed',
  'type_changed',
  'title_changed',
  'epic_changed',
  'dates_changed',
  'recurrence_changed',
  'feedback_linked',
  'feedback_unlinked',
  'comment_deleted',
  'moved_to_project',
  'moved_to_personal',
  'inbox_unlinked',
  'labels_changed',
  'github_issue_deleted',
  'github_issue_transferred',
  'github_issue_requested',
  'github_conflict_resolved',
  'deleted',
  'restored',
  'handed_to_agent',
  'checklist_changed',
  // Stage 12A: `data.key` of the other task as it was then, when both are in one project (else no key).
  'dependency_added',
  'dependency_removed',
  'unlock_added',
  'unlock_removed',
  'dependencies_dropped',
  // Stage 12G: the task's own area changed (`to` null: it takes its epic's again).
  'area_changed',
  'sort_reviewed',
] as const
export type TaskActivityKind = (typeof TASK_ACTIVITY_KINDS)[number]

export type TaskActivityEntry = { kind: TaskActivityKind; data: Record<string, unknown> }

export type TaskSnapshot = {
  status: string
  type: string
  priority: string
  title: string
  epicId: string | null
  /** The task's own area (Stage 12G); absent counts as none. */
  areaId?: string | null
  assigneeIds: string[]
  /** Calendar dates `YYYY-MM-DD`; absent counts as no date. */
  startDate?: string | null
  dueDate?: string | null
  /** The repeat rule as stored; absent counts as none. */
  recurrence?: unknown
}

const FIELD_KINDS: [
  keyof Omit<TaskSnapshot, 'assigneeIds' | 'startDate' | 'dueDate' | 'recurrence' | 'areaId'>,
  TaskActivityKind,
][] = [
  ['title', 'title_changed'],
  ['status', 'status_changed'],
  ['type', 'type_changed'],
  ['priority', 'priority_changed'],
  ['epicId', 'epic_changed'],
]

/** Activity entries for the differences between two states of a task, in a fixed order. */
export function diffTaskActivity(before: TaskSnapshot, after: TaskSnapshot): TaskActivityEntry[] {
  const entries: TaskActivityEntry[] = []
  for (const [field, kind] of FIELD_KINDS) {
    if (before[field] !== after[field]) entries.push({ kind, data: { from: before[field], to: after[field] } })
  }
  if ((before.areaId ?? null) !== (after.areaId ?? null)) {
    entries.push({ kind: 'area_changed', data: { from: before.areaId ?? null, to: after.areaId ?? null } })
  }
  const added = after.assigneeIds.filter((id) => !before.assigneeIds.includes(id))
  const removed = before.assigneeIds.filter((id) => !after.assigneeIds.includes(id))
  if (added.length || removed.length) entries.push({ kind: 'assignees_changed', data: { added, removed } })
  const dates = (snapshot: TaskSnapshot) => ({
    startDate: snapshot.startDate ?? null,
    dueDate: snapshot.dueDate ?? null,
  })
  const from = dates(before)
  const to = dates(after)
  if (from.startDate !== to.startDate || from.dueDate !== to.dueDate) {
    entries.push({ kind: 'dates_changed', data: { from, to } })
  }
  const ruleBefore = parseRecurrence(before.recurrence)
  const ruleAfter = parseRecurrence(after.recurrence)
  if (!sameRecurrence(ruleBefore, ruleAfter)) {
    entries.push({ kind: 'recurrence_changed', data: { from: ruleBefore, to: ruleAfter } })
  }
  return entries
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-12-03` as `3 Dec 2026`, read as a calendar date (no timezone). */
export function formatCalendarDate(value: unknown): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''))
  if (!match) return ''
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? ''} ${match[1]}`
}

function describeDates(from: unknown, to: unknown): string {
  const dates = (to && typeof to === 'object' ? to : {}) as { startDate?: unknown; dueDate?: unknown }
  const before = (from && typeof from === 'object' ? from : {}) as { startDate?: unknown; dueDate?: unknown }
  const start = formatCalendarDate(dates.startDate)
  const due = formatCalendarDate(dates.dueDate)
  // One side cleared while the other stayed: say which side went.
  if (start && !due && formatCalendarDate(before.dueDate) && dates.startDate === before.startDate) {
    return 'cleared the due date'
  }
  if (due && !start && formatCalendarDate(before.startDate) && dates.dueDate === before.dueDate) {
    return 'cleared the start date'
  }
  if (start && due) return start === due ? `set the dates to ${start}` : `set the dates to ${start} – ${due}`
  if (due) return `set the due date to ${due}`
  if (start) return `set the start date to ${start}`
  return 'cleared the dates'
}

function label(labels: Record<string, string>, value: unknown): string {
  return labels[String(value)] ?? String(value)
}

function names(value: unknown): string {
  const list = (Array.isArray(value) ? value : []).map((item) => `"${String(item)}"`)
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '')
}

/** `, dropping the label "a"` / `, dropping the labels "a" and "b"`, or nothing. */
function droppedText(value: unknown): string {
  const dropped = names(value)
  if (!dropped) return ''
  return `, dropping the ${Array.isArray(value) && value.length > 1 ? 'labels' : 'label'} ${dropped}`
}

function people(ids: unknown, name: (userId: string) => string): string {
  const list = (Array.isArray(ids) ? ids : []).map((id) => name(String(id)))
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '')
}

/** One short sentence (after the actor's name) for an activity entry. */
export function describeTaskActivity(entry: TaskActivityEntry, name: (userId: string) => string): string {
  const { from, to, title } = entry.data
  switch (entry.kind) {
    case 'created':
      if (entry.data.source === 'github' && entry.data.issue) return `imported it from ${String(entry.data.issue)}`
      if (entry.data.source === 'library') {
        return entry.data.kit
          ? `added it from the task library (${String(entry.data.kit)})`
          : 'added it from the task library'
      }
      return from ? `created it as the next occurrence of ${String(from)}` : 'created the task'
    case 'status_changed':
      if (entry.data.reason === 'waiting_back') return `came back from Waiting to ${label(TASK_STATUS_LABELS, to)}`
      return `moved it from ${label(TASK_STATUS_LABELS, from)} to ${label(TASK_STATUS_LABELS, to)}`
    case 'priority_changed':
      return `changed priority to ${label(TASK_PRIORITY_LABELS, to)}`
    case 'type_changed':
      return `changed type to ${label(TASK_TYPE_LABELS, to)}`
    case 'title_changed':
      return `renamed it to "${String(to)}"`
    case 'epic_changed':
      return to ? 'changed the epic' : 'removed the epic'
    case 'area_changed':
      return to ? 'changed the area' : 'set the area to follow the epic'
    case 'dates_changed':
      return describeDates(from, to)
    case 'recurrence_changed': {
      const rule = parseRecurrence(to)
      if (!rule) return 'stopped it repeating'
      const text = describeRecurrence(rule)
      return `set it to repeat ${text.charAt(0).toLowerCase()}${text.slice(1)}`
    }
    case 'assignees_changed': {
      const added = people(entry.data.added, name)
      const removed = people(entry.data.removed, name)
      return [added && `assigned ${added}`, removed && `unassigned ${removed}`].filter(Boolean).join(' and ')
    }
    case 'feedback_linked':
      return entry.data.otherProject
        ? 'linked a feedback post of another project'
        : `linked feedback "${String(title ?? '')}"`
    case 'feedback_unlinked':
      return entry.data.otherProject
        ? 'unlinked a feedback post of another project'
        : `unlinked feedback "${String(title ?? '')}"`
    case 'comment_deleted':
      return 'deleted a comment'
    case 'moved_to_project': {
      const labels = droppedText(entry.data.droppedLabels).replace(/^, /, '')
      if (!entry.data.fromProjectId) return `moved it to ${String(to)}${labels ? `, ${labels}` : ''}`
      // Between two projects: say where from and what did not come along.
      // The move stored their names: people who lost access are not in the target's member list.
      // Ids and names are stored in the same order (one list at the move).
      const storedPeople = (idsKey: string, namesKey: string) => {
        const ids = Array.isArray(entry.data[idsKey]) ? (entry.data[idsKey] as unknown[]) : []
        const stored = Array.isArray(entry.data[namesKey]) ? (entry.data[namesKey] as unknown[]) : []
        return people(ids, (id) => {
          const named = stored[ids.indexOf(id)]
          return typeof named === 'string' && named ? named : name(id)
        })
      }
      const unassigned = storedPeople('droppedAssignees', 'droppedAssigneeNames')
      const unfollowed = storedPeople('droppedFollowers', 'droppedFollowerNames')
      const feedback = Number(entry.data.droppedFeedback) || 0
      const losses = [
        unassigned && `unassigning ${unassigned}`,
        unfollowed && `removing ${unfollowed} from its followers`,
        entry.data.epicCleared && 'removing the epic',
        feedback && `unlinking ${feedback === 1 ? '1 feedback post' : `${feedback} feedback posts`}`,
        labels,
      ].filter(Boolean)
      const lossText = losses.length > 1 ? `${losses.slice(0, -1).join(', ')} and ${losses.at(-1)}` : losses[0]
      const where = (project: unknown, key: unknown) => (project ? `${String(project)} (${String(key)})` : String(key))
      return `moved it from ${where(entry.data.fromProject, from)} to ${where(entry.data.toProject, to)}${lossText ? `, ${lossText}` : ''}`
    }
    case 'moved_to_personal': {
      return `moved it to personal tasks as ${String(to)}${droppedText(entry.data.droppedLabels)}`
    }
    case 'labels_changed': {
      const added = names(entry.data.added)
      const removed = names(entry.data.removed)
      const count = (value: unknown) => (Array.isArray(value) ? value.length : 0)
      return [
        added && `added the ${count(entry.data.added) > 1 ? 'labels' : 'label'} ${added}`,
        removed && `removed the ${count(entry.data.removed) > 1 ? 'labels' : 'label'} ${removed}`,
      ]
        .filter(Boolean)
        .join(' and ')
    }
    case 'inbox_unlinked':
      return 'unlinked its Inbox conversation when it moved into this project'
    case 'github_issue_deleted':
      return `deleted the GitHub issue ${String(entry.data.issue ?? '')}`.trim()
    case 'github_issue_transferred':
      // A broken transfer may not know where the issue went.
      if (!to) return 'moved the GitHub issue to a repository this project is not connected to'
      return entry.data.broken
        ? `moved the GitHub issue to ${String(to)}, a repository this project is not connected to`
        : `moved the GitHub issue to ${String(to)}`
    case 'github_issue_requested':
      return `requested a GitHub issue in ${String(entry.data.repo ?? '')}`.trim()
    case 'github_conflict_resolved':
      return 'resolved a GitHub sync conflict'
    case 'deleted':
      return 'deleted the task'
    case 'restored':
      return 'restored the task'
    case 'handed_to_agent':
      return entry.data.agent
        ? `handed the task to an agent (${String(entry.data.agent)})`
        : 'handed the task to an agent'
    case 'checklist_changed':
      return describeChecklistChange(entry.data)
    case 'dependency_added':
      return `made it need ${String(entry.data.key ?? 'a task in another project')}`
    case 'dependency_removed':
      return `removed its need for ${String(entry.data.key ?? 'a task in another project')}`
    case 'unlock_added':
      return `made ${String(entry.data.key ?? 'a task in another project')} need it`
    case 'unlock_removed':
      return `made ${String(entry.data.key ?? 'a task in another project')} no longer need it`
    case 'dependencies_dropped': {
      const count = Number(entry.data.count) || 0
      return `dropped ${count === 1 ? '1 dependency' : `${count} dependencies`} when it moved`
    }
    case 'sort_reviewed':
      return 'sorted the task and kept it as it was'
    default:
      return 'changed the task'
  }
}
