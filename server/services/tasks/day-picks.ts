/**
 * Plan my day (Stage 12E): the tasks a person picked for one calendar day. Picks are per day and never carried over;
 * a pick only shows while the person can still open the task in the active workspace (or it is their own personal
 * task). A day is planned per workspace (`task_day_pick.organization_id`): a personal task picked while working in
 * one workspace is part of that workspace's day only. Old days are pruned on the person's next write.
 */
import { createError } from 'h3'
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { addDays } from '~/lib/task-timeline'
import { db } from '~/server/database/drizzle'
import { task, taskDayPick } from '~/server/database/schema/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import { resolveTaskListScope } from '~/server/utils/task-list-scope'
import { listTasksAcross, type TaskDto } from './tasks'

/** At most this many picks per day. */
export const DAY_PICKS_MAX = 20
/** Days of picks kept (older rows are deleted by the person's next write). */
const KEEP_DAYS = 14

function refuse(statusCode: 400 | 404, message: string): never {
  throw createError({
    statusCode,
    statusMessage: statusCode === 400 ? 'Bad Request' : 'Not Found',
    data: createErrorResponse(statusCode === 400 ? ErrorCode.VALIDATION_ERROR : ErrorCode.NOT_FOUND, message),
  })
}

/** A person's day is within one day of the server's UTC date (any time zone); anything else is refused. */
export function assertPlausibleDay(day: string, now: Date = new Date()) {
  const utc = now.toISOString().slice(0, 10)
  if (day < addDays(utc, -1) || day > addDays(utc, 1)) refuse(400, 'day must be your calendar date today')
}

/** Tasks of this workspace's projects the user can open, and their own personal tasks (live or not). */
async function workspaceSpaces(organizationId: string, userId: string) {
  const scope = await resolveTaskListScope(organizationId, userId, undefined)
  const spaces = [and(isNull(task.projectId), eq(task.ownerUserId, userId))!]
  if (scope.projectIds.length) spaces.push(inArray(task.projectId, scope.projectIds))
  return or(...spaces)!
}

/** Picks of this workspace's day: planning in one workspace never touches the picks made in another. */
function picksOfWorkspace(userId: string, organizationId: string, day: string) {
  return and(eq(taskDayPick.userId, userId), eq(taskDayPick.organizationId, organizationId), eq(taskDayPick.day, day))!
}

/** Ids among `taskIds` that are live tasks the user can open in this workspace (or their own personal tasks). */
async function openableTaskIds(organizationId: string, userId: string, taskIds: string[]): Promise<Set<string>> {
  if (!taskIds.length) return new Set()
  const spaces = await workspaceSpaces(organizationId, userId)
  const rows = await db
    .select({ id: task.id })
    .from(task)
    .where(and(inArray(task.id, taskIds), isNull(task.deletedAt), spaces))
  return new Set(rows.map((row) => row.id))
}

/** The picked task ids of a workspace's day, in pick order. */
export async function dayPickIds(userId: string, organizationId: string, day: string): Promise<string[]> {
  const rows = await db
    .select({ taskId: taskDayPick.taskId })
    .from(taskDayPick)
    .where(picksOfWorkspace(userId, organizationId, day))
    .orderBy(taskDayPick.position, taskDayPick.createdAt)
  return rows.map((row) => row.taskId)
}

/** Every pick of a day across the person's workspaces, in pick order (the OAuth connection filters them by grant). */
export async function dayPickRowsAcross(
  userId: string,
  day: string
): Promise<{ taskId: string; organizationId: string }[]> {
  return db
    .select({ taskId: taskDayPick.taskId, organizationId: taskDayPick.organizationId })
    .from(taskDayPick)
    .where(and(eq(taskDayPick.userId, userId), eq(taskDayPick.day, day)))
    .orderBy(taskDayPick.organizationId, taskDayPick.position, taskDayPick.createdAt)
}

/** The day's picks as task DTOs the user can open now (active workspace + personal), in pick order. */
export async function listDayPicks(organizationId: string, userId: string, day: string): Promise<TaskDto[]> {
  const ids = await dayPickIds(userId, organizationId, day)
  if (!ids.length) return []
  const scope = await resolveTaskListScope(organizationId, userId, undefined)
  const { tasks } = await listTasksAcross({
    projectIds: scope.projectIds,
    personalOwnerId: userId,
    actorUserId: userId,
    filters: { ids },
    limit: DAY_PICKS_MAX,
    offset: 0,
  })
  const order = new Map(ids.map((id, index) => [id, index]))
  return tasks.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
}

/** Replaces the day's picks (Plan my day → Set today). Every task must be one the user can open now. */
export async function setDayPicks(organizationId: string, userId: string, day: string, taskIds: string[]) {
  assertPlausibleDay(day)
  const ids = [...new Set(taskIds)]
  if (ids.length > DAY_PICKS_MAX) refuse(400, `At most ${DAY_PICKS_MAX} tasks a day`)
  const openable = await openableTaskIds(organizationId, userId, ids)
  if (ids.some((id) => !openable.has(id))) refuse(404, 'Task not found')
  const now = new Date()
  await db.transaction(async (tx) => {
    // One person's day at a time (two tabs planning at once): the later write wins whole.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`task-day:${userId}`}))`)
    await tx
      .delete(taskDayPick)
      .where(and(eq(taskDayPick.userId, userId), lt(taskDayPick.day, addDays(day, -KEEP_DAYS))))
    // This workspace's picks of the day; other workspaces' plans stay.
    await tx.delete(taskDayPick).where(picksOfWorkspace(userId, organizationId, day))
    if (ids.length) {
      await tx
        .insert(taskDayPick)
        .values(ids.map((taskId, position) => ({ userId, organizationId, taskId, day, position, createdAt: now })))
    }
  })
}

/** Adds one task to the day (Today, Take it); a task already picked stays where it is. */
export async function addDayPick(organizationId: string, userId: string, day: string, taskId: string) {
  assertPlausibleDay(day)
  const openable = await openableTaskIds(organizationId, userId, [taskId])
  if (!openable.has(taskId)) refuse(404, 'Task not found')
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`task-day:${userId}`}))`)
    await tx
      .delete(taskDayPick)
      .where(and(eq(taskDayPick.userId, userId), lt(taskDayPick.day, addDays(day, -KEEP_DAYS))))
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int`, max: sql<number | null>`max(${taskDayPick.position})` })
      .from(taskDayPick)
      .where(picksOfWorkspace(userId, organizationId, day))
    if (Number(row?.n ?? 0) >= DAY_PICKS_MAX) refuse(400, `At most ${DAY_PICKS_MAX} tasks a day`)
    await tx
      .insert(taskDayPick)
      .values({ userId, organizationId, taskId, day, position: Number(row?.max ?? -1) + 1, createdAt: new Date() })
      .onConflictDoNothing()
  })
}
