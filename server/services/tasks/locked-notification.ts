/**
 * A task notification stored only while its recipient can still open the project: the recipient's access rows are
 * share-locked and the notification inserted in one transaction, then announced after commit (the due-reminder
 * pattern). A revocation that commits first is seen; one that comes later waits until the notification is stored,
 * and from then on the inbox no longer matters (the task itself stays closed to them).
 */
import { inArray } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import {
  announceNotification,
  insertNotification,
  prefersNotification,
  type CreateNotificationParams,
} from '~/server/utils/notifications'
import { lockAccessSnapshot, roleIn } from './access-lock'

/** Stores and announces the notification if `params.userId` can open `projectId` and wants this type. */
export async function notifyProjectMemberLocked(projectId: string, params: CreateNotificationParams): Promise<boolean> {
  const created = await db.transaction(async (tx) => {
    // The actor too: the notification points at them, so their user row is held (key share) like the recipient's.
    const people = params.actorUserId ? [params.userId, params.actorUserId] : [params.userId]
    const access = await lockAccessSnapshot(tx, [projectId], people)
    if (!roleIn(access, projectId, params.userId)) return null
    const rows = await tx.select({ id: user.id, settings: user.settings }).from(user).where(inArray(user.id, people))
    const recipient = rows.find((row) => row.id === params.userId)
    if (!recipient || !prefersNotification(recipient.settings, params.type)) return null
    // An actor whose account was deleted meanwhile keeps their name on it, not the reference.
    const actorGone = Boolean(params.actorUserId) && !rows.some((row) => row.id === params.actorUserId)
    return (await insertNotification(actorGone ? { ...params, actorUserId: undefined } : params, tx)) ?? null
  })
  if (!created) return false
  announceNotification(created, params)
  return true
}
