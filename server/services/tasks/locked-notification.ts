/**
 * A task notification stored only while its recipient can still open the project: the recipient's access rows are
 * share-locked and the notification inserted in one transaction, then announced after commit (the due-reminder
 * pattern). A revocation that commits first is seen; one that comes later waits until the notification is stored,
 * and from then on the inbox no longer matters (the task itself stays closed to them).
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { isModuleEnabled } from '~/lib/modules'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { task } from '~/server/database/schema/tasks'
import {
  announceNotification,
  insertNotification,
  prefersNotification,
  type CreateNotificationParams,
} from '~/server/utils/notifications'
import { queueNotificationEmail } from '~/server/services/notification-email/queue'
import { lockAccessSnapshot, roleIn } from './access-lock'

/**
 * Stores and announces the notification if `params.userId` can open `projectId`, Tasks is on there, the task
 * (`options.taskId`) is still a live task of that project, and they want this type. A move or deletion that commits
 * first is seen; one that commits later is like any later change to a task someone was told about.
 */
export async function notifyProjectMemberLocked(
  projectId: string,
  params: CreateNotificationParams,
  options: { taskId?: string } = {}
): Promise<boolean> {
  const created = await db.transaction(async (tx) => {
    // The actor too: the notification points at them, so their user row is held (key share) like the recipient's.
    const people = params.actorUserId ? [params.userId, params.actorUserId] : [params.userId]
    const access = await lockAccessSnapshot(tx, [projectId], people)
    if (!roleIn(access, projectId, params.userId)) return null
    const settings = access.projects.get(projectId)?.settings as Record<string, unknown> | null | undefined
    if (!isModuleEnabled(settings ?? null, 'tasksEnabled')) return null
    if (options.taskId) {
      const [live] = await tx
        .select({ id: task.id })
        .from(task)
        .where(and(eq(task.id, options.taskId), eq(task.projectId, projectId), isNull(task.deletedAt)))
      if (!live) return null
    }
    const rows = await tx.select({ id: user.id, settings: user.settings }).from(user).where(inArray(user.id, people))
    const recipient = rows.find((row) => row.id === params.userId)
    if (!recipient || !prefersNotification(recipient.settings, params.type)) return null
    // An actor whose account was deleted meanwhile keeps their name on it, not the reference.
    const actorGone = Boolean(params.actorUserId) && !rows.some((row) => row.id === params.actorUserId)
    const inserted = await insertNotification(actorGone ? { ...params, actorUserId: undefined } : params, tx)
    // Collected into their next notification email when they chose email for this kind (same transaction).
    if (inserted && options.taskId) {
      await queueNotificationEmail(tx, { notification: inserted, settings: recipient.settings, taskId: options.taskId })
    }
    return inserted ?? null
  })
  if (!created) return false
  announceNotification(created, params)
  return true
}
