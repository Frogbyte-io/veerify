import { runTaskDueReminders } from '~/server/services/tasks/reminders'
import { defineScheduledTask } from '../registry'

export const TASK_DUE_REMINDERS_TASK_NAME = 'tasks:due-reminders'

export const taskDueRemindersTask = defineScheduledTask(TASK_DUE_REMINDERS_TASK_NAME, '*/15 * * * *', () =>
  runTaskDueReminders()
)
