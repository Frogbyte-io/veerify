/**
 * Stage 12H: what a project's meeting goes through, read from its tasks. Each step is a list of task ids; the meeting
 * freezes them when it starts (`task_meeting.agenda`).
 *
 * Extension points (keep them additive):
 * - `STUCK_PROVIDERS`: each returns why tasks are stuck: overdue and slow, and (Stage 12A, #287) Waiting (reason,
 *   since when) and Blocked (the open tasks it needs).
 * - `READY_FILTERS`: each keeps the To do tasks that may be offered on "Ready, nobody on it": only Ready ones (no open
 *   need, Stage 12A).
 */
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notExists, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskActivity, taskAssignee, taskDependency, taskProjectSettings } from '~/server/database/schema/tasks'
import { MEETING_LIMITS, MEETING_SLOW_DAYS, type MeetingAgenda, type StuckReason } from '~/lib/task-meeting'
import { formatTaskKey } from '~/lib/tasks'
import { alias } from 'drizzle-orm/pg-core'
import { readinessCondition } from './dependencies'

export type AgendaContext = { since: Date; now: Date; today: string }

// Parameter names in function types are not runtime bindings.
// eslint-disable-next-line no-unused-vars
export type StuckProvider = (projectId: string, ctx: AgendaContext) => Promise<Map<string, StuckReason[]>>
// eslint-disable-next-line no-unused-vars
export type ReadyFilter = (projectId: string, taskIds: string[], ctx: AgendaContext) => Promise<Set<string>>

const OPEN = ne(task.status, 'done')

/** Overdue (due before today) and slow (In progress or Review with no status change for `MEETING_SLOW_DAYS`). */
export const overdueAndSlow: StuckProvider = async (projectId, ctx) => {
  const live = and(eq(task.projectId, projectId), isNull(task.deletedAt), OPEN)
  const cutoff = new Date(ctx.now.getTime() - MEETING_SLOW_DAYS * 86_400_000)
  // Timestamps are stored in UTC without a zone: compare and read them as UTC text, whatever the process's zone.
  const lastChange = sql`coalesce((select max(${taskActivity.createdAt}) from ${taskActivity} where ${taskActivity.taskId} = ${task.id} and ${taskActivity.kind} = 'status_changed'), ${task.createdAt})`
  const [overdue, slow] = await Promise.all([
    db
      .select({ id: task.id, dueDate: task.dueDate })
      .from(task)
      .where(and(live, lt(task.dueDate, ctx.today)))
      .orderBy(asc(task.dueDate), asc(task.number))
      .limit(MEETING_LIMITS.stuck),
    db
      .select({ id: task.id, since: sql<string>`(${lastChange})::text` })
      .from(task)
      .where(
        and(
          live,
          inArray(task.status, ['in_progress', 'review']),
          sql`${lastChange} <= ${cutoff.toISOString()}::timestamp`
        )
      )
      .orderBy(asc(lastChange), asc(task.number))
      .limit(MEETING_LIMITS.stuck),
  ])
  const out = new Map<string, StuckReason[]>()
  for (const row of overdue) out.set(row.id, [{ kind: 'overdue', since: row.dueDate }])
  for (const row of slow) {
    const since = row.since ? new Date(`${row.since.replace(' ', 'T')}Z`).toISOString() : null
    out.set(row.id, [...(out.get(row.id) ?? []), { kind: 'slow', since }])
  }
  return out
}

/** How many needed keys a Blocked reason names before "+N more". */
const BLOCKED_KEYS_SHOWN = 3

/**
 * Waiting (status Waiting: its reason, since when) and Blocked (To do or Backlog with an open need, as the list's
 * Blocked filter: the keys it needs). Needs in other projects are counted, not named: a meeting's people may not be
 * able to open them.
 */
export const waitingAndBlocked: StuckProvider = async (projectId) => {
  const live = and(eq(task.projectId, projectId), isNull(task.deletedAt))
  const needed = alias(task, 'needed')
  const [waiting, blocked] = await Promise.all([
    db
      .select({ id: task.id, reason: task.waitingReason, since: sql<string | null>`(${task.waitingSince})::text` })
      .from(task)
      .where(and(live, eq(task.status, 'waiting')))
      .orderBy(asc(task.waitingSince), asc(task.number))
      .limit(MEETING_LIMITS.stuck),
    db
      .select({ id: task.id })
      .from(task)
      .where(and(live, readinessCondition('blocked')))
      .orderBy(asc(task.position), asc(task.number))
      .limit(MEETING_LIMITS.stuck),
  ])
  const out = new Map<string, StuckReason[]>()
  for (const row of waiting) {
    const since = row.since ? new Date(`${row.since.replace(' ', 'T')}Z`).toISOString() : null
    out.set(row.id, [{ kind: 'waiting', since, text: row.reason?.trim() || null }])
  }
  if (!blocked.length) return out
  const needs = await db
    .select({
      taskId: taskDependency.taskId,
      projectId: needed.projectId,
      number: needed.number,
      key: taskProjectSettings.key,
    })
    .from(taskDependency)
    .innerJoin(needed, eq(needed.id, taskDependency.needsTaskId))
    .leftJoin(taskProjectSettings, eq(taskProjectSettings.projectId, needed.projectId))
    .where(
      and(
        inArray(
          taskDependency.taskId,
          blocked.map((row) => row.id)
        ),
        isNull(needed.deletedAt),
        ne(needed.status, 'done')
      )
    )
    .orderBy(asc(needed.number))
  const byTask = new Map<string, { keys: string[]; elsewhere: number }>()
  for (const need of needs) {
    const entry = byTask.get(need.taskId) ?? { keys: [], elsewhere: 0 }
    if (need.projectId === projectId && need.key) entry.keys.push(formatTaskKey(need.key, need.number))
    else entry.elsewhere += 1
    byTask.set(need.taskId, entry)
  }
  for (const row of blocked) {
    const entry = byTask.get(row.id)
    out.set(row.id, [...(out.get(row.id) ?? []), { kind: 'blocked', since: null, text: blockedText(entry) }])
  }
  return out
}

/** "ACME-3, ACME-4 and 1 more" (null when nothing can be named). */
function blockedText(entry: { keys: string[]; elsewhere: number } | undefined): string | null {
  if (!entry) return null
  const shown = entry.keys.slice(0, BLOCKED_KEYS_SHOWN)
  const more = entry.keys.length - shown.length + entry.elsewhere
  if (!shown.length) return more ? `${more} task${more === 1 ? '' : 's'} in another project` : null
  return more ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}

/** Only Ready tasks (To do with no open need) are offered on "Ready, nobody on it". */
export const readyOnly: ReadyFilter = async (projectId, taskIds) => {
  if (!taskIds.length) return new Set()
  const rows = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.projectId, projectId), inArray(task.id, taskIds), readinessCondition('ready')))
  return new Set(rows.map((row) => row.id))
}

export const STUCK_PROVIDERS: StuckProvider[] = [overdueAndSlow, waitingAndBlocked]
export const READY_FILTERS: ReadyFilter[] = [readyOnly]

const REASON_ORDER: Record<StuckReason['kind'], number> = { blocked: 0, overdue: 1, waiting: 2, slow: 3 }

function sinceKey(reason: StuckReason): string {
  return reason.since ?? '9999'
}

/** The steps' task ids for a project now. */
export async function buildMeetingAgenda(projectId: string, ctx: AgendaContext): Promise<MeetingAgenda> {
  const live = and(eq(task.projectId, projectId), isNull(task.deletedAt))

  const [wins, stuckMaps] = await Promise.all([
    db
      .select({ id: task.id })
      .from(task)
      .where(and(live, eq(task.status, 'done'), gte(task.completedAt, ctx.since)))
      .orderBy(desc(task.completedAt))
      .limit(MEETING_LIMITS.wins),
    Promise.all(STUCK_PROVIDERS.map((provider) => provider(projectId, ctx))),
  ])

  const reasons = new Map<string, StuckReason[]>()
  for (const map of stuckMaps) {
    for (const [id, list] of map) reasons.set(id, [...(reasons.get(id) ?? []), ...list])
  }
  const stuck = [...reasons.entries()]
    .map(([taskId, list]) => ({
      taskId,
      reasons: [...list].sort((a, b) => REASON_ORDER[a.kind] - REASON_ORDER[b.kind]),
    }))
    .sort((a, b) => {
      const ra = a.reasons[0]
      const rb = b.reasons[0]
      return REASON_ORDER[ra.kind] - REASON_ORDER[rb.kind] || sinceKey(ra).localeCompare(sinceKey(rb))
    })
    .slice(0, MEETING_LIMITS.stuck)
  const stuckIds = new Set(stuck.map((entry) => entry.taskId))

  const unassigned = notExists(db.select().from(taskAssignee).where(eq(taskAssignee.taskId, task.id)))
  const todo = await db
    .select({ id: task.id })
    .from(task)
    // Ready only (no open need) in SQL, so blocked tasks never use up the read.
    .where(and(live, eq(task.status, 'todo'), unassigned, readinessCondition('ready')))
    .orderBy(asc(task.position), asc(task.number))
    .limit(MEETING_LIMITS.unowned + stuckIds.size)
  let unownedIds = todo.map((row) => row.id).filter((id) => !stuckIds.has(id))
  for (const filter of READY_FILTERS) {
    const keep = await filter(projectId, unownedIds, ctx)
    unownedIds = unownedIds.filter((id) => keep.has(id))
  }
  const unowned = unownedIds.slice(0, MEETING_LIMITS.unowned)
  const taken = new Set([...stuckIds, ...unowned])

  const created = await db
    .select({ id: task.id })
    .from(task)
    .where(and(live, OPEN, gte(task.createdAt, ctx.since)))
    .orderBy(desc(task.createdAt), desc(task.number))
    .limit(MEETING_LIMITS.new + taken.size)
  const fresh = created
    .map((row) => row.id)
    .filter((id) => !taken.has(id))
    .slice(0, MEETING_LIMITS.new)

  return { wins: wins.map((row) => row.id), stuck, unowned, new: fresh }
}

/** Every task id the agenda names. */
export function agendaTaskIds(agenda: MeetingAgenda): string[] {
  return [...new Set([...agenda.wins, ...agenda.stuck.map((entry) => entry.taskId), ...agenda.unowned, ...agenda.new])]
}
