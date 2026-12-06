import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { task } from '~/server/database/schema/tasks'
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
