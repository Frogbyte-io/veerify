import { createCronHttpHandler } from '~/server/services/scheduler'
import { REPLY_FOLLOW_UPS_TASK_NAME } from '~/server/services/scheduler/tasks/reply-follow-ups'

/**
 * @openapi
 * /api/cron/support-reply-follow-ups:
 *   get:
 *     tags: [Internal]
 *     summary: Run the rules and resolve of Inbox replies released after their Undo hold
 *     operationId: cronSupportReplyFollowUps
 *     responses:
 *       200: { description: Follow-up pass executed }
 *       401: { description: Missing or invalid cron secret }
 */
export default createCronHttpHandler(REPLY_FOLLOW_UPS_TASK_NAME)
