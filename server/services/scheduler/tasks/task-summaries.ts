import { runTaskSummaries } from '~/server/services/tasks/summary'
import { defineScheduledTask } from '../registry'

/** AI summaries of long task descriptions with the workspace's own key (Stage 12K, every minute). */
export const TASK_SUMMARIES_TASK_NAME = 'tasks:summaries'

export const taskSummariesTask = defineScheduledTask(TASK_SUMMARIES_TASK_NAME, '* * * * *', () => runTaskSummaries())
