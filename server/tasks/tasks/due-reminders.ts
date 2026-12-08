import { taskDueRemindersTask } from '~/server/services/scheduler/tasks/task-due-reminders'

export default defineTask({
  meta: {
    name: 'tasks:due-reminders',
    description: 'Remind assignees (and owners of personal tasks) on the due date of their tasks.',
  },
  async run() {
    const result = await taskDueRemindersTask.handler()
    return { result }
  },
})
