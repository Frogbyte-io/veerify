import { createCronHttpHandler } from '~/server/services/scheduler'
import { SNOOZE_WAKE_TASK_NAME } from '~/server/services/scheduler/tasks/snooze-wake'

/**
 * @openapi
 * /api/cron/support-snooze-wake:
 *   get:
 *     tags: [Internal]
 *     summary: Reopen snoozed inbox conversations whose snooze time has come
 *     operationId: cronSupportSnoozeWake
 *     responses:
 *       200: { description: Wake pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
export default createCronHttpHandler(SNOOZE_WAKE_TASK_NAME)
