import { eq, and, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { feedbackSubscription, project } from '~/server/database/schema/feedback'
import { notification } from '~/server/database/schema/notifications'
import { user } from '~/server/database/schema/auth'
import { listProjectMembers } from '~/server/utils/project-summary'
import { createLogger } from '~/server/utils/logger'
import { publishRealtime, userChannel } from '~/server/services/realtime'
import { sendPushToUser } from '~/server/services/push'

const logger = createLogger('notifications')

export type NotificationType =
  | 'status_change'
  | 'new_comment'
  | 'new_feedback'
  | 'feedback_pinned'
  | 'sla_breach'
  | 'conversation_assigned'
  | 'conversation_mention'
  /** A support reply the user wrote finally failed or bounced (`reply-failure-notifications.ts`). */
  | 'reply_failed'
  /** Someone joined the workspace through a signup domain; sent to its owners and admins. Ungated. */
  | 'member_joined'
  | 'task_assigned'
  /** Mentioned in a task description or comment (`notifyTaskMentioned`). */
  | 'task_mention'
  /** Status, comment or assignee change on a task the user follows (`notifyTaskFollowers`). */
  | 'task_activity'
  /** A task of theirs is due today (`server/services/tasks/reminders.ts`). */
  | 'task_due'
  /** A reminder the user set on a task (`server/services/tasks/custom-reminders.ts`); no toggle: they asked for it. */
  | 'task_reminder'
  /** A GitHub issue assigned to the user became a task (`server/services/github/sync-inbound.ts`). */
  | 'task_imported'
  /** A task assigned to the user and its GitHub issue were changed differently (Stage 07B). */
  | 'task_sync_conflict'

/**
 * Which user preference key gates each notification type.
 *
 * A type absent from this map is ungated and always delivered (subject to the
 * global `inAppNotifications` switch) - `feedback_pinned` has no toggle of its
 * own today. Keys must stay in step with `DEFAULT_PREFERENCES` in
 * `server/api/notifications/preferences.get.ts` and the zod whitelist in
 * `preferences.put.ts`, or a toggle silently does nothing.
 *
 * `marketingDigest` is not a notification type: it gates the daily Marketing
 * mentions digest email (`server/services/marketing/mentions/digest.ts`).
 */
const PREFERENCE_KEY_BY_TYPE: Partial<Record<NotificationType, string>> = {
  new_feedback: 'newFeedback',
  status_change: 'statusChanges',
  new_comment: 'newComments',
  conversation_assigned: 'conversationAssigned',
  conversation_mention: 'conversationMentions',
  task_assigned: 'taskAssigned',
  task_mention: 'taskMentions',
  task_activity: 'taskFollowing',
  task_due: 'taskDueReminders',
  // "GitHub sync": issues imported for the user and tasks whose GitHub issue was changed differently.
  task_imported: 'githubSync',
  task_sync_conflict: 'githubSync',
}

/**
 * Merges `patch` into the user's stored notification preferences in one UPDATE, so two saves of different keys at
 * the same time (a toggle and the automatic reminder timezone) both persist; other `settings` keys are kept too.
 * Returns the stored preferences after the merge.
 */
export async function mergeNotificationPreferences(
  userId: string,
  patch: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const stored = sql`${user.settings} -> 'notificationPreferences'`
  const [row] = await db
    .update(user)
    .set({
      settings: sql`coalesce(${user.settings}, '{}'::jsonb) || jsonb_build_object('notificationPreferences',
        (case when jsonb_typeof(${stored}) = 'object' then ${stored} else '{}'::jsonb end) || ${JSON.stringify(patch)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(user.id, userId))
    .returning({ settings: user.settings })
  return (row?.settings?.notificationPreferences as Record<string, unknown> | undefined) ?? {}
}

/** The slice of `user.settings` this module reads. */
interface NotificationSettings {
  notificationPreferences?: Record<string, unknown> | null
}

/** Does this user's settings blob permit an in-app notification of this type? */
export function prefersNotification(
  settings: NotificationSettings | null | undefined,
  type: NotificationType
): boolean {
  const prefs = settings?.notificationPreferences
  // No preferences saved yet - default to enabled, matching the API defaults.
  if (!prefs) return true
  if (prefs.inAppNotifications === false) return false

  const key = PREFERENCE_KEY_BY_TYPE[type]
  if (key && prefs[key] === false) return false

  return true
}

export interface CreateNotificationParams {
  userId: string
  type: NotificationType
  title: string
  body?: string
  link?: string
  feedbackId?: string
  projectId?: string
  actorUserId?: string
  actorName?: string
}

type NotificationExecutor = Pick<typeof db, 'insert'>
type NotificationRow = typeof notification.$inferSelect

/**
 * Inserts a notification row, on `executor` (a transaction) when given, so it commits or rolls back with the
 * caller's write. Throws on failure. Call `announceNotification` once it has committed.
 */
export async function insertNotification(
  params: CreateNotificationParams,
  executor: NotificationExecutor = db
): Promise<NotificationRow | undefined> {
  const [created] = await executor
    .insert(notification)
    .values({
      id: crypto.randomUUID(),
      userId: params.userId,
      type: params.type,
      title: params.title,
      body: params.body || null,
      link: params.link || null,
      feedbackId: params.feedbackId || null,
      projectId: params.projectId || null,
      actorUserId: params.actorUserId || null,
      actorName: params.actorName || null,
      isRead: false,
      createdAt: new Date(),
    })
    .returning()
  return created
}

/**
 * Tells the user's connected clients and subscribed devices about a committed notification.
 *
 * Only the id travels on realtime: the client refetches through the normal authorized endpoint, so a
 * subscription bug can leak the existence of a notification, never its contents. Push is fire and forget: a slow
 * push service must never hold up the request that caused the notification.
 */
export function announceNotification(created: NotificationRow, params: CreateNotificationParams): void {
  void publishRealtime(userChannel(params.userId), {
    type: 'notification.created',
    userId: params.userId,
  })
  void sendPushToUser(params.userId, {
    title: params.title,
    body: params.body,
    link: params.link,
    tag: created.id,
    type: params.type,
  })
}

/**
 * Creates an in-app notification for a single user.
 */
export async function createNotification(params: CreateNotificationParams) {
  try {
    const created = await insertNotification(params)
    if (created) announceNotification(created, params)
    return created
  } catch (err) {
    logger.error('Failed to create notification', {
      userId: params.userId,
      type: params.type,
      error: err instanceof Error ? err.message : err,
    })
    return null
  }
}

/**
 * Creates in-app notifications for everyone who can open a project (workspace owners/admins,
 * project members, and every workspace member of a workspace-wide project), optionally
 * excluding a specific user (e.g. the actor who triggered the event).
 *
 * Returns the ids of every member it considered, opted out or not, so `notifyFeedbackSubscribers`
 * can skip them instead of sending a second copy (and a second push).
 */
export async function notifyProjectMembers(
  projectId: string,
  excludeUserId: string | null,
  params: Omit<CreateNotificationParams, 'userId' | 'projectId'>
): Promise<string[]> {
  try {
    const [proj] = await db.select().from(project).where(eq(project.id, projectId)).limit(1)

    if (!proj) return []

    const members = await listProjectMembers(proj)

    // Create notifications for each member (excluding the actor)
    const recipientIds = members.filter((m) => m.userId !== excludeUserId).map((m) => m.userId)

    if (recipientIds.length === 0) return []

    // Check notification preferences for recipients
    const users = await db
      .select({ id: user.id, settings: user.settings })
      .from(user)
      .where(inArray(user.id, recipientIds))

    const filteredRecipients = users.filter((u) => prefersNotification(u.settings, params.type))

    await Promise.allSettled(
      filteredRecipients.map((u) =>
        createNotification({
          ...params,
          userId: u.id,
          projectId,
        })
      )
    )
    return recipientIds
  } catch (err) {
    logger.error('Failed to notify project members', {
      projectId,
      type: params.type,
      error: err instanceof Error ? err.message : err,
    })
    return []
  }
}

/**
 * Creates an in-app notification for one user, honouring their preferences.
 *
 * `createNotification` deliberately does not check preferences - the fan-out
 * helpers below batch that lookup across many recipients. Single-recipient
 * events (a support conversation being assigned, an agent being mentioned)
 * have no batch to amortise, so they need this wrapper rather than calling
 * `createNotification` directly and silently ignoring the user's toggles.
 */
export async function notifyUser(
  userId: string,
  params: Omit<CreateNotificationParams, 'userId'>
): Promise<Awaited<ReturnType<typeof createNotification>>> {
  try {
    const [recipient] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, userId)).limit(1)

    if (!recipient) return null
    if (!prefersNotification(recipient.settings, params.type)) return null

    return await createNotification({ ...params, userId })
  } catch (err) {
    logger.error('Failed to notify user', {
      userId,
      type: params.type,
      error: err instanceof Error ? err.message : err,
    })
    return null
  }
}

/**
 * Creates in-app notifications for logged-in users subscribed to a feedback item
 * whose notifyChannel is 'app' or 'both'.
 * Excludes a specific user (e.g. the actor) and any users already notified as project members.
 */
export async function notifyFeedbackSubscribers(
  feedbackId: string,
  excludeUserId: string | null,
  excludeUserIds: string[],
  params: Omit<CreateNotificationParams, 'userId'>
) {
  try {
    // Get subscribers with 'app' or 'both' channel who have a userId (logged-in)
    const subscribers = await db
      .select({
        userId: feedbackSubscription.userId,
        notifyChannel: feedbackSubscription.notifyChannel,
      })
      .from(feedbackSubscription)
      .where(and(eq(feedbackSubscription.feedbackId, feedbackId), isNotNull(feedbackSubscription.userId)))

    // Filter to app/both channels, exclude actor and already-notified project members
    const allExcluded = new Set([...excludeUserIds, ...(excludeUserId ? [excludeUserId] : [])])
    const recipients = subscribers.filter(
      (s) => s.userId && !allExcluded.has(s.userId) && (s.notifyChannel === 'app' || s.notifyChannel === 'both')
    )

    if (recipients.length === 0) return

    await Promise.allSettled(
      recipients.map((s) =>
        createNotification({
          ...params,
          userId: s.userId!,
        })
      )
    )
  } catch (err) {
    logger.error('Failed to notify feedback subscribers', {
      feedbackId,
      type: params.type,
      error: err instanceof Error ? err.message : err,
    })
  }
}
