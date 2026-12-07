import { runCustomTaskReminders } from '~/server/services/tasks/custom-reminders'
import { runTaskDueReminders } from '~/server/services/tasks/reminders'
import { defineScheduledTask } from '../registry'

export const TASK_DUE_REMINDERS_TASK_NAME = 'tasks:due-reminders'

/** Due-date reminders, and the custom reminders people set on tasks (every 5 minutes, so those are close to time). */
export const taskDueRemindersTask = defineScheduledTask(TASK_DUE_REMINDERS_TASK_NAME, '*/5 * * * *', async () => {
  // Independent passes: one failing does not skip the other; the run still fails after both have run.
  const [due, custom] = await Promise.allSettled([runTaskDueReminders(), runCustomTaskReminders()])
  if (due.status === 'rejected') throw due.reason
  if (custom.status === 'rejected') throw custom.reason
  return { due: due.value, custom: custom.value }
})
