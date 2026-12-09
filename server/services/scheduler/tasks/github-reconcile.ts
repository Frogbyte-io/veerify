import { reconcileSweep } from '~/server/services/github/reconcile'
import { defineScheduledTask } from '../registry'

export const GITHUB_RECONCILE_TASK_NAME = 'tasks:github-reconcile'

/** Every 10 minutes: what GitHub webhooks missed (fingerprints, the "since" sweep, repository names and access). */
export const githubReconcileTask = defineScheduledTask(GITHUB_RECONCILE_TASK_NAME, '*/10 * * * *', () =>
  reconcileSweep()
)
