import { replyFollowUpsTask } from '~/server/services/scheduler/tasks/reply-follow-ups'

export default defineTask({
  meta: {
    name: 'support:reply-follow-ups',
    description: 'Run the rules and "send and resolve" of Inbox replies released after their Undo hold.',
  },
  async run() {
    const result = await replyFollowUpsTask.handler()
    return { result }
  },
})
