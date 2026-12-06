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
  'feedback_linked',
  'feedback_unlinked',
  'comment_deleted',
  'moved_to_project',
  'moved_to_personal',
] as const
export type TaskActivityKind = (typeof TASK_ACTIVITY_KINDS)[number]

export type TaskActivityEntry = { kind: TaskActivityKind; data: Record<string, unknown> }

export type TaskSnapshot = {
  status: string
  type: string
  priority: string
  title: string
  epicId: string | null
  assigneeIds: string[]
}

const FIELD_KINDS: [keyof Omit<TaskSnapshot, 'assigneeIds'>, TaskActivityKind][] = [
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
  const added = after.assigneeIds.filter((id) => !before.assigneeIds.includes(id))
  const removed = before.assigneeIds.filter((id) => !after.assigneeIds.includes(id))
  if (added.length || removed.length) entries.push({ kind: 'assignees_changed', data: { added, removed } })
  return entries
}

function label(labels: Record<string, string>, value: unknown): string {
  return labels[String(value)] ?? String(value)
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
      return 'created the task'
    case 'status_changed':
      return `moved it from ${label(TASK_STATUS_LABELS, from)} to ${label(TASK_STATUS_LABELS, to)}`
    case 'priority_changed':
      return `changed priority to ${label(TASK_PRIORITY_LABELS, to)}`
    case 'type_changed':
      return `changed type to ${label(TASK_TYPE_LABELS, to)}`
    case 'title_changed':
      return `renamed it to "${String(to)}"`
    case 'epic_changed':
      return to ? 'changed the epic' : 'removed the epic'
    case 'assignees_changed': {
      const added = people(entry.data.added, name)
      const removed = people(entry.data.removed, name)
      return [added && `assigned ${added}`, removed && `unassigned ${removed}`].filter(Boolean).join(' and ')
    }
    case 'feedback_linked':
      return `linked feedback "${String(title ?? '')}"`
    case 'feedback_unlinked':
      return `unlinked feedback "${String(title ?? '')}"`
    case 'comment_deleted':
      return 'deleted a comment'
    case 'moved_to_project':
      return `moved it to ${String(to)}`
    case 'moved_to_personal':
      return `moved it to personal tasks as ${String(to)}`
    default:
      return 'changed the task'
  }
}
