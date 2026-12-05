/**
 * @openapi
 * /api/cron/status-retention:
 *   get:
 *     tags: [Internal]
 *     summary: Prune old status monitor history
 *     operationId: cronStatusRetention
 *     responses:
 *       200: { description: Status retention pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { STATUS_RETENTION_TASK_NAME } from '~/server/services/scheduler/tasks/status-retention'

export default createCronHttpHandler(STATUS_RETENTION_TASK_NAME)
