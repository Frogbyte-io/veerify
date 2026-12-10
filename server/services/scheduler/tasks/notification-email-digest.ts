import { runNotificationEmailDigest } from '~/server/services/notification-email/digest'
import { defineScheduledTask } from '../registry'

/** Notification emails: one per person, 10 minutes after their oldest waiting notification (every minute). */
export const NOTIFICATION_EMAIL_DIGEST_TASK_NAME = 'notifications:email-digest'

export const notificationEmailDigestTask = defineScheduledTask(NOTIFICATION_EMAIL_DIGEST_TASK_NAME, '* * * * *', () =>
  runNotificationEmailDigest()
)
