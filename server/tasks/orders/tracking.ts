import { orderTrackingTask } from '~/server/services/scheduler/tasks/order-tracking'

export default defineTask({
  meta: { name: 'orders:tracking', description: 'Ask the tracking provider about parcels of open orders.' },
  async run() {
    return { result: await orderTrackingTask.handler() }
  },
})
