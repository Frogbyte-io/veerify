import { runEpicSummaries, runTaskSummaries } from '~/server/services/tasks/summary'
import { defineScheduledTask } from '../registry'

/** AI summaries of long task and epic descriptions with the workspace's own key (Stages 12K and 12J, every minute). */
export const TASK_SUMMARIES_TASK_NAME = 'tasks:summaries'

export const taskSummariesTask = defineScheduledTask(TASK_SUMMARIES_TASK_NAME, '* * * * *', async () => ({
  tasks: await runTaskSummaries(),
  epics: await runEpicSummaries(),
}))
