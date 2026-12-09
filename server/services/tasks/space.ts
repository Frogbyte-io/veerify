import { createError } from 'h3'
import { and, eq, isNull, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { task, type TaskRow } from '~/server/database/schema/tasks'
import { createErrorResponse, ErrorCode } from '~/server/utils/response'
import type { Tx } from './counter'

/**
 * Where a task lives: a project, or one person's personal space. Personal tasks are private to their owner,
 * so a personal space is only ever built from the caller's own user id.
 */
export type TaskSpace = { kind: 'project'; projectId: string } | { kind: 'personal'; userId: string }

/** A project id (the common case, kept for existing callers) or a space. */
export type SpaceRef = string | TaskSpace

export function projectSpace(projectId: string): TaskSpace {
  return { kind: 'project', projectId }
}

export function personalSpace(userId: string): TaskSpace {
  return { kind: 'personal', userId }
}

export function toSpace(ref: SpaceRef): TaskSpace {
  return typeof ref === 'string' ? projectSpace(ref) : ref
}

/** Matches the tasks of the space, and nothing else: a project id never matches a personal task. */
export function spaceWhere(space: TaskSpace): SQL {
  return space.kind === 'project'
    ? eq(task.projectId, space.projectId)
    : and(isNull(task.projectId), eq(task.ownerUserId, space.userId))!
}

/** The columns that place a task in the space. */
export function spaceColumns(space: TaskSpace): { projectId: string | null; ownerUserId: string | null } {
  return space.kind === 'project'
    ? { projectId: space.projectId, ownerUserId: null }
    : { projectId: null, ownerUserId: space.userId }
}

export function spaceLockKey(space: TaskSpace): string {
  return space.kind === 'project' ? `tasks:${space.projectId}` : `tasks:user:${space.userId}`
}

/**
 * Serializes task writes within each space (positions, numbers, mentions) until the transaction ends. Several
 * spaces are locked in a fixed order, so two writers locking the same pair can never deadlock.
 */
export async function lockTaskSpaces(tx: Tx, spaces: TaskSpace[]): Promise<void> {
  const keys = [...new Set(spaces.map(spaceLockKey))].sort()
  for (const key of keys) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}

/**
 * Locks the task's space and re-reads the task there. A route authorizes a task before it writes, and a transfer
 * can commit in between; taking the same lock as the transfer and checking again means a comment, link or
 * feedback link never lands on a task that has left the space (404 "Task not found"). Call it first in the
 * write's transaction.
 */
export async function lockLiveTask(tx: Tx, ref: SpaceRef, taskId: string): Promise<TaskRow> {
  const space = toSpace(ref)
  await lockTaskSpaces(tx, [space])
  const [row] = await tx
    .select()
    .from(task)
    .where(and(eq(task.id, taskId), spaceWhere(space), isNull(task.deletedAt)))
  if (!row) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: createErrorResponse(ErrorCode.NOT_FOUND, 'Task not found'),
    })
  }
  return row
}

/**
 * A task's write time for this write: now, but always after the row's previous one, so two writes in the same
 * millisecond (or a clock that stands still) still leave different `updatedAt` values. Undo's version check
 * (`expectUpdatedAt`) relies on every write that changes what an Undo would put back moving it.
 */
export function nextWriteTime(now: Date = new Date()): SQL<Date> {
  return sql<Date>`greatest(${now.toISOString()}::timestamp, ${task.updatedAt} + interval '1 millisecond')`
}

/** Join condition for a task's child rows: `taskId` belongs to a live task that is still in the space. */
export function liveTaskIn(ref: SpaceRef, taskId: AnyColumn): SQL {
  return and(eq(task.id, taskId), spaceWhere(toSpace(ref)), isNull(task.deletedAt))!
}
