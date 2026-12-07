import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { task, taskActivity } from '~/server/database/schema/tasks'
import type { TaskActivityEntry, TaskActivityKind } from '~/lib/task-activity'
import type { Tx } from './counter'
import { liveTaskIn, type SpaceRef } from './space'

export type TaskActivityDto = {
  id: string
  kind: TaskActivityKind
  data: Record<string, unknown>
  actor: { id: string; name: string; image: string | null } | null
  createdAt: string
}

let lastActivityMs = 0

/** Strictly increasing in this process, so entries of one change (and of quick successive changes) keep their order. */
function nextActivityTime(): Date {
  lastActivityMs = Math.max(Date.now(), lastActivityMs + 1)
  return new Date(lastActivityMs)
}

/** Appends entries to a task's activity log, inside the transaction that made the change. */
export async function recordTaskActivity(
  tx: Tx,
  taskId: string,
  actorUserId: string | null,
  entries: TaskActivityEntry[]
): Promise<void> {
  if (!entries.length) return
  await tx.insert(taskActivity).values(
    entries.map((entry) => ({
      id: randomUUID(),
      taskId,
      actorUserId,
      kind: entry.kind,
      data: entry.data,
      createdAt: nextActivityTime(),
    }))
  )
}

/** A task's activity, oldest first; empty unless the task is live in the space. */
export async function listTaskActivity(space: SpaceRef, taskId: string): Promise<TaskActivityDto[]> {
  const rows = await db
    .select({
      id: taskActivity.id,
      kind: taskActivity.kind,
      data: taskActivity.data,
      createdAt: taskActivity.createdAt,
      actorId: user.id,
      actorName: user.name,
      actorImage: user.image,
    })
    .from(taskActivity)
    .innerJoin(task, liveTaskIn(space, taskActivity.taskId))
    .leftJoin(user, eq(user.id, taskActivity.actorUserId))
    .where(eq(taskActivity.taskId, taskId))
    .orderBy(asc(taskActivity.createdAt), asc(taskActivity.id))
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as TaskActivityKind,
    data: row.data,
    actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '', image: row.actorImage ?? null } : null,
    createdAt: row.createdAt.toISOString(),
  }))
}
