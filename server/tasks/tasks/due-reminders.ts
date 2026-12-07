import { taskDueRemindersTask } from '~/server/services/scheduler/tasks/task-due-reminders'

export default defineTask({
  meta: {
    name: 'tasks:due-reminders',
    description: 'Send due-date reminders and the reminders people set on tasks.',
  },
  async run() {
    const result = await taskDueRemindersTask.handler()
    return { result }
  },
})
