import { sql } from 'drizzle-orm'
import { pgTable, text, timestamp, boolean, index, integer, date } from 'drizzle-orm/pg-core'
import { user } from './auth'
import { feedback, project } from './feedback'
import { task } from './tasks'

// In-app notifications for authenticated users
export const notification = pgTable(
  'notification',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // Notification type: status_change, new_comment, new_feedback, team_invite, etc.
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    // Optional link to navigate to when clicked
    link: text('link'),
    // Related entity references for grouping/deduplication
    feedbackId: text('feedback_id').references(() => feedback.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
    // Actor who triggered the notification (null for system notifications)
    actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    isRead: boolean('is_read')
      .$defaultFn(() => false)
      .notNull(),
    readAt: timestamp('read_at'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Index for querying notifications by user (most common query)
    userIdx: index('notification_user_idx').on(table.userId),
    // Composite index for user + read status (unread count, filtering)
    userReadIdx: index('notification_user_read_idx').on(table.userId, table.isRead),
    // Composite index for user + created date + id (stable keyset pagination)
    userCreatedAtIdx: index('notification_user_created_at_idx').on(table.userId, table.createdAt, table.id),
    // Index for querying by feedback (cleanup on feedback delete)
    feedbackIdx: index('notification_feedback_idx').on(table.feedbackId),
  })
)

// Web Push subscriptions: one row per browser/device that opted in to push notifications.
// The endpoint is the push service URL; p256dh/auth are the browser's public key and auth
// secret used to encrypt payloads (RFC 8291). Not secrets on their own, but scoped to a user.
export const pushSubscription = pgTable(
  'push_subscription',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userIdx: index('push_subscription_user_idx').on(table.userId),
  })
)

/**
 * Notifications waiting to go out by email (`server/services/notification-email/`). A row is added in the same
 * transaction as its notification when the recipient chose email for that kind; the `notifications:email-digest`
 * job sends one email per person 10 minutes after their oldest waiting row, with every row waiting by then, checks
 * each item again first (done, unassigned, moved, access lost) and marks them sent. Sent rows are kept 7 days.
 */
export const notificationEmailQueue = pgTable(
  'notification_email_queue',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    notificationId: text('notification_id').references(() => notification.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    taskId: text('task_id').references(() => task.id, { onDelete: 'cascade' }),
    // `task_due`: the due date the reminder was for; the item is dropped when the task's due date changed since.
    dueDate: date('due_date', { mode: 'string' }),
    actorName: text('actor_name'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
    // Set when the email went out, or when every item was dropped; null while waiting.
    sentAt: timestamp('sent_at'),
    // Failed sends; the job gives up on a row after `MAX_SEND_ATTEMPTS` (`digest.ts`).
    attempts: integer('attempts').notNull().default(0),
    // After a failed send: not retried before this time (backoff doubles per attempt).
    nextAttemptAt: timestamp('next_attempt_at'),
  },
  (table) => ({
    pendingIdx: index('notification_email_queue_pending_idx')
      .on(table.userId, table.createdAt)
      .where(sql`${table.sentAt} is null`),
    sentIdx: index('notification_email_queue_sent_idx').on(table.sentAt),
    taskIdx: index('notification_email_queue_task_idx').on(table.taskId),
    notificationIdx: index('notification_email_queue_notification_idx').on(table.notificationId),
  })
)

/**
 * The address a person's notification emails go to when it is not their account email. A new address is held as
 * `pendingAddress` until the 6-digit code mailed to it is entered (only a hash is stored); no row, or no `address`,
 * means the account email (only while it is verified).
 */
export const userNotificationEmail = pgTable('user_notification_email', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  address: text('address'),
  pendingAddress: text('pending_address'),
  codeHash: text('code_hash'),
  codeExpiresAt: timestamp('code_expires_at'),
  codeAttempts: integer('code_attempts').notNull().default(0),
  codeSentAt: timestamp('code_sent_at'),
  updatedAt: timestamp('updated_at')
    .$defaultFn(() => new Date())
    .notNull(),
})

// Native app devices (the Android shell, `docs/plans/2026-12-25-android-app.md`): one row per FCM registration token.
export const pushDevice = pgTable(
  'push_device',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    platform: text('platform').$type<'android'>().notNull(),
    token: text('token').notNull().unique(),
    deviceName: text('device_name'),
    appVersion: text('app_version'),
    createdAt: timestamp('created_at')
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => ({
    userIdx: index('push_device_user_idx').on(table.userId),
  })
)
