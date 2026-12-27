import { runOrderTracking } from '~/server/services/orders/tracking'
import { defineScheduledTask } from '../registry'

/** Live tracking of order parcels (#302, every 5 minutes). */
export const ORDER_TRACKING_TASK_NAME = 'orders:tracking'

export const orderTrackingTask = defineScheduledTask(ORDER_TRACKING_TASK_NAME, '*/5 * * * *', () => runOrderTracking())
