import { newsletterRetentionTask } from '~/server/services/scheduler/tasks/newsletter-retention'

export default defineTask({
  meta: {
    name: 'newsletter:retention',
    description: 'Delete newsletter signups left unconfirmed for 30 days, and subscribers left with no list.',
  },
  async run() {
    const result = await newsletterRetentionTask.handler()
    return { result }
  },
})
