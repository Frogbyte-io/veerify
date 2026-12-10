import { notificationEmailDigestTask } from '~/server/services/scheduler/tasks/notification-email-digest'

export default defineTask({
  meta: {
    name: 'notifications:email-digest',
    description: 'Send each person one email with the notifications they chose email for, 10 minutes after the first.',
  },
  async run() {
    const result = await notificationEmailDigestTask.handler()
    return { result }
  },
})
