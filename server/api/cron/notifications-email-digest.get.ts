/**
 * @openapi
 * /api/cron/notifications-email-digest:
 *   get:
 *     tags: [Internal]
 *     summary: Send collected notification emails
 *     operationId: cronNotificationsEmailDigest
 *     responses:
 *       200: { description: Notification emails sent }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { NOTIFICATION_EMAIL_DIGEST_TASK_NAME } from '~/server/services/scheduler/tasks/notification-email-digest'

export default createCronHttpHandler(NOTIFICATION_EMAIL_DIGEST_TASK_NAME)
