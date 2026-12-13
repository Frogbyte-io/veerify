import { runEpicSummaries, runTaskSummaries } from '~/server/services/tasks/summary'
import { defineScheduledTask } from '../registry'

/** AI summaries of long task and epic descriptions with the workspace's own key (Stages 12K and 12J, every minute). */
export const TASK_SUMMARIES_TASK_NAME = 'tasks:summaries'

// The epic pass runs even when the task pass failed; the run still fails afterwards, so the failure is seen.
export const taskSummariesTask = defineScheduledTask(TASK_SUMMARIES_TASK_NAME, '* * * * *', async () => {
  const [tasks, epics] = await Promise.allSettled([runTaskSummaries(), runEpicSummaries()])
  if (tasks.status === 'rejected') throw tasks.reason
  if (epics.status === 'rejected') throw epics.reason
  return { tasks: tasks.value, epics: epics.value }
})
