/**
 * @openapi
 * /api/cron/newsletter-retention:
 *   get:
 *     tags: [Internal]
 *     summary: Delete unconfirmed newsletter signups
 *     operationId: cronNewsletterRetention
 *     responses:
 *       200: { description: Retention purge executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { NEWSLETTER_RETENTION_TASK_NAME } from '~/server/services/scheduler/tasks/newsletter-retention'

export default createCronHttpHandler(NEWSLETTER_RETENTION_TASK_NAME)
