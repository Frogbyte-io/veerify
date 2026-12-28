/**
 * @openapi
 * /api/cron/marketing-reports:
 *   get:
 *     tags: [Internal]
 *     summary: Email the marketing reports that are due
 *     operationId: cronMarketingReports
 *     responses:
 *       200: { description: Reports job executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { MARKETING_REPORTS_TASK_NAME } from '~/server/services/scheduler/tasks/marketing-reports'

export default createCronHttpHandler(MARKETING_REPORTS_TASK_NAME)
