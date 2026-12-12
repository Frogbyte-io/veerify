import { taskDueRemindersTask } from '~/server/services/scheduler/tasks/task-due-reminders'

export default defineTask({
  meta: {
    name: 'tasks:due-reminders',
    description: 'Send due-date and custom task reminders; bring Waiting tasks back on their date.',
  },
  async run() {
    const result = await taskDueRemindersTask.handler()
    return { result }
  },
})
