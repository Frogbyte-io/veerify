import { readGithubAppConfig } from './config'

/**
 * Runs due GitHub sync ops in the background right after a change committed (Stage 07B; best effort, the minute job
 * `tasks:github-sync` is the safety net). The worker is loaded lazily, so task services can call this without
 * importing the sync code (which imports them). Off in unit and integration tests, which run the worker themselves.
 */
export function kickSyncOps(): void {
  if (process.env.VITEST || !readGithubAppConfig()) return
  void import('./sync-worker').then((worker) => worker.kickSyncWorker())
}
