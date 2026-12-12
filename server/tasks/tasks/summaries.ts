import { taskSummariesTask } from '~/server/services/scheduler/tasks/task-summaries'

export default defineTask({
  meta: {
    name: 'tasks:summaries',
    description: "Write AI summaries of long task descriptions with the workspace's own AI key.",
  },
  async run() {
    const result = await taskSummariesTask.handler()
    return { result }
  },
})
