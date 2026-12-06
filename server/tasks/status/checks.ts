import { statusChecksTask } from '~/server/services/scheduler/tasks/status-checks'

export default defineTask({
  meta: {
    name: 'status:checks',
    description: 'Check due status monitors and send down, recovery and reminder alerts.',
  },
  async run() {
    const result = await statusChecksTask.handler()
    return { result }
  },
})
