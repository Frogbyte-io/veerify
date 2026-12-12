/**
 * Stage 12J: the epic page. Shared by the epic panel, its full view and the server: how an epic is opened over the
 * Tasks list, its progress and task groups, the "Target at risk" rule and the activity lines.
 */
import { formatCalendarDate } from './task-activity'
import { parseEpicRef } from './tasks'

/** Whether a `?task=` value names an epic (`KEY-E<n>`) rather than a task. */
export function isEpicKey(ref: unknown): boolean {
  return typeof ref === 'string' && parseEpicRef(ref) !== null
}

/** The Tasks page query that opens `epic` in the pane / sheet over the current list (`full` for the large view). */
export function epicPanelQuery(
  query: Record<string, unknown>,
  epic: { key: string; projectId: string },
  options: { full?: boolean } = {}
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...query, task: epic.key, taskProject: epic.projectId }
  if (options.full) next.full = '1'
  else delete next.full
  return next
}

/** A link that opens the epic over the project's Tasks list from anywhere. */
export function epicPanelLink(epic: { key: string; projectId: string }) {
  return { path: '/tasks', query: epicPanelQuery({ project: epic.projectId }, epic) }
}

/** The epic's full page. */
export function epicPageLink(epic: { key: string; projectId: string }) {
  return { path: `/tasks/epics/${epic.key}`, query: { project: epic.projectId } }
}

/** What the epic page needs of a task. */
export type EpicTask = {
  key: string
  status: string
  readiness?: 'ready' | 'blocked' | null
  needs?: { key: string; status: string }[]
  needsHidden?: number
}

export type EpicProgress = {
  total: number
  done: number
  /** In progress and Review. */
  inProgress: number
  waiting: number
  /** Open tasks that need open tasks first (Stage 12A readiness). */
  blocked: number
  /** The other open tasks. */
  todo: number
}

const IN_PROGRESS = new Set(['in_progress', 'review'])

function bucketOf(task: EpicTask): 'done' | 'inProgress' | 'waiting' | 'blocked' | 'todo' {
  if (task.status === 'done') return 'done'
  if (IN_PROGRESS.has(task.status)) return 'inProgress'
  if (task.status === 'waiting') return 'waiting'
  if (task.readiness === 'blocked') return 'blocked'
  return 'todo'
}

/** The epic's progress from its live tasks: each task counts in exactly one bucket. */
export function epicProgress(tasks: readonly EpicTask[]): EpicProgress {
  const out: EpicProgress = { total: tasks.length, done: 0, inProgress: 0, waiting: 0, blocked: 0, todo: 0 }
  for (const task of tasks) out[bucketOf(task)]++
  return out
}

export const EPIC_TASK_GROUPS = [
  { key: 'inProgress', label: 'In progress' },
  { key: 'stuck', label: 'Waiting / Blocked' },
  { key: 'todo', label: 'To do' },
  { key: 'done', label: 'Done' },
] as const
export type EpicTaskGroupKey = (typeof EPIC_TASK_GROUPS)[number]['key']

/** The epic's tasks by state, in list order inside each group; empty groups are left out. */
export function epicTaskGroups<T extends EpicTask>(
  tasks: readonly T[]
): { key: EpicTaskGroupKey; label: string; tasks: T[] }[] {
  const byGroup: Record<EpicTaskGroupKey, T[]> = { inProgress: [], stuck: [], todo: [], done: [] }
  for (const task of tasks) {
    const bucket = bucketOf(task)
    byGroup[bucket === 'waiting' || bucket === 'blocked' ? 'stuck' : bucket].push(task)
  }
  return EPIC_TASK_GROUPS.map((group) => ({ ...group, tasks: byGroup[group.key] })).filter(
    (group) => group.tasks.length
  )
}

/** How close the target must be for a blocked task to put it at risk. */
export const EPIC_RISK_DAYS = 14

export type EpicTargetRisk =
  | { kind: 'passed'; open: number; text: string }
  | { kind: 'at_risk'; taskKey: string; openNeeds: number; text: string }
  | null

const DAY_MS = 24 * 60 * 60 * 1000

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

function openNeedsOf(task: EpicTask): number {
  return (task.needs || []).filter((need) => need.status !== 'done').length + (task.needsHidden || 0)
}

/**
 * The "Target at risk" hint, kept simple on purpose. Nothing for a closed epic, one without a target date or without
 * open tasks. **Passed**: the target is before `today` and tasks are open. **At risk**: the target is at most
 * `EPIC_RISK_DAYS` days away and an open task of the epic is Blocked (needs open tasks); the hint names the blocked
 * task with the most open needs. `today` is the viewer's calendar date (`YYYY-MM-DD`).
 */
export function epicTargetRisk(
  epic: { status: string; targetDate: string | null },
  tasks: readonly EpicTask[],
  today: string
): EpicTargetRisk {
  if (epic.status !== 'open' || !epic.targetDate) return null
  const open = tasks.filter((task) => task.status !== 'done')
  if (!open.length) return null
  const days = daysBetween(today, epic.targetDate)
  if (days < 0) {
    return { kind: 'passed', open: open.length, text: `Target passed: ${open.length} open ${plural(open.length)}` }
  }
  if (days > EPIC_RISK_DAYS) return null
  let worst: { task: EpicTask; needs: number } | null = null
  for (const task of open) {
    if (bucketOf(task) !== 'blocked') continue
    const needs = openNeedsOf(task)
    if (!worst || needs > worst.needs) worst = { task, needs }
  }
  if (!worst) return null
  const needs = Math.max(worst.needs, 1)
  return {
    kind: 'at_risk',
    taskKey: worst.task.key,
    openNeeds: needs,
    text: `Target at risk: ${worst.task.key} needs ${needs} open ${plural(needs)}`,
  }
}

function plural(n: number): string {
  return n === 1 ? 'task' : 'tasks'
}

export const EPIC_ACTIVITY_KINDS = [
  'created',
  'title',
  'description',
  'status',
  'target_date',
  'lead',
  'area',
  'parent',
  'comment_deleted',
] as const
export type EpicActivityKind = (typeof EPIC_ACTIVITY_KINDS)[number]

export type EpicActivityEntry = { kind: string; data: Record<string, unknown> }

/**
 * One activity row as a line after the actor's name ("set the target to 15 Jan 2027"). `names` resolves user ids
 * (the lead) and `data.toName` / `data.toTitle` carry names stored at write time (areas, parents).
 */
export function epicActivityText(entry: EpicActivityEntry, name: (id: string) => string = () => 'someone'): string {
  const to = entry.data.to
  switch (entry.kind) {
    case 'created':
      return 'created the epic'
    case 'title':
      return `renamed it to "${String(to ?? '')}"`
    case 'description':
      return 'edited the description'
    case 'status':
      return to === 'closed' ? 'closed the epic' : 'reopened the epic'
    case 'target_date':
      return to ? `set the target to ${formatCalendarDate(to)}` : 'cleared the target date'
    case 'lead':
      return to ? `made ${name(String(to))} the lead` : 'removed the lead'
    case 'area':
      return entry.data.toName ? `set the area to ${String(entry.data.toName)}` : 'cleared the area'
    case 'parent':
      return entry.data.toTitle ? `moved it inside ${String(entry.data.toTitle)}` : 'moved it to the top level'
    case 'comment_deleted':
      return 'deleted a comment'
    default:
      return 'changed the epic'
  }
}
