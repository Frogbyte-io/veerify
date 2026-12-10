import { eq, sql } from 'drizzle-orm'
import type { db } from '~/server/database/drizzle'
import { taskCounter, taskPersonalCounter } from '~/server/database/schema/tasks'

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * A caller's own authorization check, run inside a task write's transaction after the service has taken its locks
 * and made its access checks, just before it writes (e.g. an OAuth connection share-locking its grant and token). It
 * throws to stop the write.
 */
export type TaskWriteGuard = (tx: Tx) => Promise<void>

/**
 * A caller's checks around a task write: `guard` right after the service's locks (above), `beforeCommit` as the last
 * step inside the transaction, after every later lock wait (e.g. a token that must not have expired meanwhile).
 */
export type TaskWriteChecks = { guard?: TaskWriteGuard; beforeCommit?: () => void }

/** Serializes task writes within a project (positions, numbers, mentions) until the transaction ends. */
export async function lockProjectTasks(tx: Tx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'tasks:' + projectId}, 0))`)
}

/**
 * Next task number for a project, gap-free under concurrency (same algorithm as
 * `allocateConversationDisplayId` in `server/utils/support-counter.ts`). Call inside the transaction that
 * inserts the task, so the row lock holds until the insert commits.
 */
export async function allocateTaskNumber(tx: Tx, projectId: string): Promise<number> {
  const [existing] = await tx.select().from(taskCounter).where(eq(taskCounter.projectId, projectId)).for('update')
  if (existing) {
    await tx
      .update(taskCounter)
      .set({ nextNumber: existing.nextNumber + 1 })
      .where(eq(taskCounter.projectId, projectId))
    return existing.nextNumber
  }

  const inserted = await tx
    .insert(taskCounter)
    .values({ projectId, nextNumber: 2 })
    .onConflictDoNothing()
    .returning({ projectId: taskCounter.projectId })
  if (inserted.length > 0) return 1

  // Lost the race to create the row: the winner has committed by now, so it is visible.
  const [row] = await tx.select().from(taskCounter).where(eq(taskCounter.projectId, projectId)).for('update')
  if (!row) throw new Error(`task_counter row for project ${projectId} vanished between insert and re-select`)
  await tx
    .update(taskCounter)
    .set({ nextNumber: row.nextNumber + 1 })
    .where(eq(taskCounter.projectId, projectId))
  return row.nextNumber
}

/** Next personal task number (`ME-n`) for a user; same algorithm as `allocateTaskNumber`, never reused. */
export async function allocatePersonalTaskNumber(tx: Tx, userId: string): Promise<number> {
  const inserted = await tx
    .insert(taskPersonalCounter)
    .values({ userId, nextNumber: 2 })
    .onConflictDoNothing()
    .returning({ userId: taskPersonalCounter.userId })
  if (inserted.length > 0) return 1
  const [row] = await tx
    .update(taskPersonalCounter)
    .set({ nextNumber: sql`${taskPersonalCounter.nextNumber} + 1` })
    .where(eq(taskPersonalCounter.userId, userId))
    .returning({ next: taskPersonalCounter.nextNumber })
  if (!row) throw new Error(`task_personal_counter row for user ${userId} vanished`)
  return row.next - 1
}
