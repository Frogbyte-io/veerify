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
