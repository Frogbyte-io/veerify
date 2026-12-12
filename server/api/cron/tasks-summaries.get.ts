/**
 * @openapi
 * /api/cron/tasks-summaries:
 *   get:
 *     tags: [Internal]
 *     summary: Write AI summaries of long task descriptions
 *     operationId: cronTasksSummaries
 *     responses:
 *       200: { description: Summaries written }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { TASK_SUMMARIES_TASK_NAME } from '~/server/services/scheduler/tasks/task-summaries'

export default createCronHttpHandler(TASK_SUMMARIES_TASK_NAME)
