import { githubSyncTask } from '~/server/services/scheduler/tasks/github-sync'

export default defineTask({
  meta: {
    name: 'tasks:github-sync',
    description: 'Send due GitHub sync ops (task and comment pushes, issue creates, reads).',
  },
  async run() {
    const result = await githubSyncTask.handler()
    return { result }
  },
})
