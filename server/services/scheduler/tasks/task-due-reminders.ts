import { runCustomTaskReminders } from '~/server/services/tasks/custom-reminders'
import { runTaskDueReminders } from '~/server/services/tasks/reminders'
import { runWaitingWake } from '~/server/services/tasks/waiting'
import { defineScheduledTask } from '../registry'

export const TASK_DUE_REMINDERS_TASK_NAME = 'tasks:due-reminders'

/**
 * Due-date reminders, the custom reminders people set on tasks (every 5 minutes, so those are close to time), and
 * Waiting tasks coming back to To do on their date (Stage 12A).
 */
export const taskDueRemindersTask = defineScheduledTask(TASK_DUE_REMINDERS_TASK_NAME, '*/5 * * * *', async () => {
  // Independent passes: one failing does not skip the other; the run still fails after both have run.
  const [due, custom, waiting] = await Promise.allSettled([
    runTaskDueReminders(),
    runCustomTaskReminders(),
    runWaitingWake(),
  ])
  if (due.status === 'rejected') throw due.reason
  if (custom.status === 'rejected') throw custom.reason
  if (waiting.status === 'rejected') throw waiting.reason
  return { due: due.value, custom: custom.value, waiting: waiting.value }
})
