import { userDisplayName } from '~/server/utils/user-display-name'
import { and, asc, eq, ne } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { project } from '~/server/database/schema/feedback'
import { task, taskFollower } from '~/server/database/schema/tasks'
import { isModuleEnabled } from '~/lib/modules'
import { hasProjectAccess } from '~/server/utils/project-access'
import type { Tx } from './counter'
import { liveTaskIn, lockLiveTask, type SpaceRef } from './space'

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

/** Only `keepUserId` follows from now on (also when they did not before): a task moved to personal is theirs alone. */
export async function keepOnlyFollower(tx: Tx, taskId: string, keepUserId: string): Promise<void> {
  await tx.delete(taskFollower).where(and(eq(taskFollower.taskId, taskId), ne(taskFollower.userId, keepUserId)))
  await addTaskFollowers(tx, taskId, [keepUserId])
}

/**
 * Who follows the task, by name, and whether `userId` is one of them; empty unless the task is still live in the space
 * the caller was authorized for (a task that moved away in between shows nothing of its new project).
 */
export async function getTaskFollowState(spaceRef: SpaceRef, taskId: string, userId: string): Promise<TaskFollowState> {
  const followers = await db
    .select({ id: user.id, name: userDisplayName, image: user.image })
    .from(taskFollower)
    .innerJoin(task, liveTaskIn(spaceRef, taskFollower.taskId))
    .innerJoin(user, eq(user.id, taskFollower.userId))
    .where(eq(taskFollower.taskId, taskId))
    .orderBy(asc(userDisplayName))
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
  return getTaskFollowState(spaceRef, taskId, userId)
}

/**
 * Followers of a project task to notify about a change: everyone but the people in `exclude` (the actor, people
 * told more specifically about the same write). Check `mayNotifyAboutTask` for each right before notifying.
 */
export async function followersToNotify(params: { taskId: string; exclude: string[] }): Promise<string[]> {
  const excluded = new Set(params.exclude)
  const rows = await db
    .select({ userId: taskFollower.userId })
    .from(taskFollower)
    .where(eq(taskFollower.taskId, params.taskId))
  return rows.map((row) => row.userId).filter((id) => !excluded.has(id))
}

/**
 * Whether `userId` may be told about the task now: it is still a live task of `projectId`, Tasks is on there, and
 * they can open the project (the access check the task routes use).
 */
export async function mayNotifyAboutTask(taskId: string, projectId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ projectId: task.projectId, deletedAt: task.deletedAt, settings: project.settings })
    .from(task)
    .leftJoin(project, eq(project.id, task.projectId))
    .where(eq(task.id, taskId))
  if (!row || row.deletedAt || row.projectId !== projectId) return false
  if (!isModuleEnabled(row.settings as Record<string, unknown> | null, 'tasksEnabled')) return false
  return hasProjectAccess(projectId, userId)
}
