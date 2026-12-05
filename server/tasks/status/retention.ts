import { statusRetentionTask } from '~/server/services/scheduler/tasks/status-retention'

export default defineTask({
  meta: {
    name: 'status:retention',
    description: 'Prune old status checks, hourly rollups and resolved incidents.',
  },
  async run() {
    const result = await statusRetentionTask.handler()
    return { result }
  },
})
