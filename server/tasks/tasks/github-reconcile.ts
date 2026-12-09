import { githubReconcileTask } from '~/server/services/scheduler/tasks/github-reconcile'

export default defineTask({
  meta: {
    name: 'tasks:github-reconcile',
    description: 'Catch what GitHub webhooks missed: changed issues, missed imports, renamed or moved repositories.',
  },
  async run() {
    const result = await githubReconcileTask.handler()
    return { result }
  },
})
