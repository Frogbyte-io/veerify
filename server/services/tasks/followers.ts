import { and, asc, eq, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { taskFollower } from '~/server/database/schema/tasks'
import { hasProjectAccess } from '~/server/utils/project-access'
import type { Tx } from './counter'
import { lockLiveTask, type SpaceRef } from './space'

export type TaskFollowState = {
  following: boolean
  followers: { id: string; name: string; image: string | null }[]
}

/** Makes these people follow the task (already following is fine). Runs inside the caller's task write. */
export async function addTaskFollowers(tx: Tx, taskId: string, userIds: (string | null | undefined)[]): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))]
  if (!ids.length) return
  await tx
    .insert(taskFollower)
    .values(ids.map((userId) => ({ taskId, userId })))
    .onConflictDoNothing()
}

/** Everyone but `keepUserId` stops following: a task moved to personal is its owner's alone. */
export async function keepOnlyFollower(tx: Tx, taskId: string, keepUserId: string): Promise<void> {
  await tx.delete(taskFollower).where(and(eq(taskFollower.taskId, taskId), ne(taskFollower.userId, keepUserId)))
}

/** Who follows the task, by name, and whether `userId` is one of them. */
export async function getTaskFollowState(taskId: string, userId: string): Promise<TaskFollowState> {
  const followers = await db
    .select({ id: user.id, name: user.name, image: user.image })
    .from(taskFollower)
    .innerJoin(user, eq(user.id, taskFollower.userId))
    .where(eq(taskFollower.taskId, taskId))
    .orderBy(asc(user.name))
  return { following: followers.some((follower) => follower.id === userId), followers }
}

/** Follows or unfollows the task for `userId`, under the task space lock (404 when the task is gone). */
export async function setTaskFollowing(
  spaceRef: SpaceRef,
  taskId: string,
  userId: string,
  following: boolean
): Promise<TaskFollowState> {
  await db.transaction(async (tx) => {
    await lockLiveTask(tx, spaceRef, taskId)
    if (following) await addTaskFollowers(tx, taskId, [userId])
    else await tx.delete(taskFollower).where(and(eq(taskFollower.taskId, taskId), eq(taskFollower.userId, userId)))
  })
  return getTaskFollowState(taskId, userId)
}

/**
 * Followers of a project task to notify about a change: not anyone in `exclude` (the actor, people told more
 * specifically about the same write) and only people who can still open the project.
 */
export async function followersToNotify(params: {
  taskId: string
  projectId: string
  exclude: string[]
}): Promise<string[]> {
  const excluded = new Set(params.exclude)
  const rows = await db
    .select({ userId: taskFollower.userId })
    .from(taskFollower)
    .where(eq(taskFollower.taskId, params.taskId))
  const candidates = rows.map((row) => row.userId).filter((id) => !excluded.has(id))
  const allowed: string[] = []
  for (const userId of candidates) {
    if (await hasProjectAccess(params.projectId, userId)) allowed.push(userId)
  }
  return allowed
}

