/**
 * @openapi
 * /api/cron/tasks-github-deliveries-prune:
 *   get:
 *     tags: [Internal]
 *     summary: Forget GitHub webhook deliveries older than 7 days
 *     operationId: cronTasksGithubDeliveriesPrune
 *     responses:
 *       200: { description: Prune pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { GITHUB_DELIVERIES_PRUNE_TASK_NAME } from '~/server/services/scheduler/tasks/github-deliveries-prune'

export default createCronHttpHandler(GITHUB_DELIVERIES_PRUNE_TASK_NAME)
