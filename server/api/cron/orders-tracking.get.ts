/**
 * @openapi
 * /api/cron/orders-tracking:
 *   get:
 *     tags: [Internal]
 *     summary: Track parcels of open orders
 *     operationId: cronOrdersTracking
 *     responses:
 *       200: { description: Parcels registered and read }
 *       401: { description: Missing or invalid cron secret }
 */
import { createCronHttpHandler } from '~/server/services/scheduler'
import { ORDER_TRACKING_TASK_NAME } from '~/server/services/scheduler/tasks/order-tracking'

export default createCronHttpHandler(ORDER_TRACKING_TASK_NAME)
