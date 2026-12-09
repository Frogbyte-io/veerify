import { runDueSyncOps } from '~/server/services/github/sync-worker'
import { defineScheduledTask } from '../registry'

export const GITHUB_SYNC_TASK_NAME = 'tasks:github-sync'

/** Every minute: due GitHub sync ops (pushes, creates, comment syncs, reads), retries included. */
export const githubSyncTask = defineScheduledTask(GITHUB_SYNC_TASK_NAME, '* * * * *', () => runDueSyncOps())
