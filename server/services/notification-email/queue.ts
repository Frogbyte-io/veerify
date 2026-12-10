import { randomUUID } from 'node:crypto'
import type { db } from '~/server/database/drizzle'
import { notificationEmailQueue } from '~/server/database/schema/notifications'
import { prefersNotificationChannel, type NotificationType } from '~/server/utils/notifications'

/**
 * Notification types that can be sent by email. Must match the rows that offer email in `PREFERENCE_CHANNELS`
 * (`lib/notification-channels.ts`); `tests/notification-channels.test.ts` checks it.
 */
export const EMAIL_NOTIFICATION_TYPES = new Set<NotificationType>(['task_assigned', 'task_due'])

/** How long the oldest waiting item waits for more before the email goes out. */
export const EMAIL_BATCH_WINDOW_MS = 10 * 60 * 1000

type QueueExecutor = Pick<typeof db, 'insert'>

/**
 * Adds a stored notification to the person's next notification email, when its type can be emailed and they chose
 * email for it. Call it on the transaction that inserted the notification, so both commit or neither does.
 * Returns whether a row was added.
 */
export async function queueNotificationEmail(
  executor: QueueExecutor,
  params: {
    notification: { id: string; userId: string; type: string; actorName?: string | null }
    settings: { notificationPreferences?: Record<string, unknown> | null } | null | undefined
    taskId: string
    dueDate?: string | null
  }
): Promise<boolean> {
  const type = params.notification.type as NotificationType
  if (!EMAIL_NOTIFICATION_TYPES.has(type)) return false
  if (!prefersNotificationChannel(params.settings, type, 'email')) return false
  await executor.insert(notificationEmailQueue).values({
    id: randomUUID(),
    userId: params.notification.userId,
    notificationId: params.notification.id,
    type,
    taskId: params.taskId,
    dueDate: params.dueDate ?? null,
    actorName: params.notification.actorName ?? null,
    createdAt: new Date(),
  })
  return true
}
