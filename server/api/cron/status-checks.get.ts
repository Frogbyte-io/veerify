/**
 * @openapi
 * /api/cron/status-checks:
 *   get:
 *     tags: [Internal]
 *     summary: Check due status monitors
 *     operationId: cronStatusChecks
 *     responses:
 *       200: { description: Status check pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { STATUS_CHECKS_TASK_NAME } from '~/server/services/scheduler/tasks/status-checks'

export default createCronHttpHandler(STATUS_CHECKS_TASK_NAME)
