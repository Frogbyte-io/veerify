import { runCustomTaskReminders } from '~/server/services/tasks/custom-reminders'
import { runTaskDueReminders } from '~/server/services/tasks/reminders'
import { defineScheduledTask } from '../registry'

export const TASK_DUE_REMINDERS_TASK_NAME = 'tasks:due-reminders'

/** Due-date reminders, and the custom reminders people set on tasks (every 5 minutes, so those are close to time). */
export const taskDueRemindersTask = defineScheduledTask(TASK_DUE_REMINDERS_TASK_NAME, '*/5 * * * *', async () => ({
  due: await runTaskDueReminders(),
  custom: await runCustomTaskReminders(),
}))
