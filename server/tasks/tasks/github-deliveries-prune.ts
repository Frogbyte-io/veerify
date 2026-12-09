import { githubDeliveriesPruneTask } from '~/server/services/scheduler/tasks/github-deliveries-prune'

export default defineTask({
  meta: {
    name: 'tasks:github-deliveries-prune',
    description: 'Forget GitHub webhook deliveries older than 7 days.',
  },
  async run() {
    const result = await githubDeliveriesPruneTask.handler()
    return { result }
  },
})
