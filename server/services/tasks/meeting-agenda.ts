/**
 * Stage 12H: what a project's meeting goes through, read from its tasks. Each step is a list of task ids; the meeting
 * freezes them when it starts (`task_meeting.agenda`).
 *
 * Extension points for later stages (keep them additive):
 * - `STUCK_PROVIDERS`: each returns why tasks are stuck. Stage 12A adds one for `waiting` (reason, back-on date) and
 *   `blocked` (open tasks it needs).
 * - `READY_FILTERS`: each keeps the To do tasks that may be offered on "Ready, nobody on it". Stage 12A adds one that
 *   keeps only Ready (not Blocked) tasks.
 */
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notExists, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { task, taskActivity, taskAssignee } from '~/server/database/schema/tasks'
import { MEETING_LIMITS, MEETING_SLOW_DAYS, type MeetingAgenda, type StuckReason } from '~/lib/task-meeting'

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

export const STUCK_PROVIDERS: StuckProvider[] = [overdueAndSlow]
export const READY_FILTERS: ReadyFilter[] = []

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
    .where(and(live, eq(task.status, 'todo'), unassigned))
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
