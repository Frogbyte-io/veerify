import { newsletterRetentionTask } from '~/server/services/scheduler/tasks/newsletter-retention'

export default defineTask({
  meta: {
    name: 'newsletter:retention',
    description: 'Delete newsletter signups left unconfirmed for 30 days.',
  },
  async run() {
    const result = await newsletterRetentionTask.handler()
    return { result }
  },
})
