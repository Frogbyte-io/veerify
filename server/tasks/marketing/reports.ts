import { marketingReportsTask } from '~/server/services/scheduler/tasks/marketing-reports'

export default defineTask({
  meta: {
    name: 'marketing:reports',
    description: 'Email the weekly and monthly marketing reports that are due.',
  },
  async run() {
    const result = await marketingReportsTask.handler()
    return { result }
  },
})
