import { createLogger } from '~/server/utils/logger'
import { safeErrorFields } from '~/server/utils/safe-error'
import { readGithubAppConfig } from './config'

/**
 * Runs due GitHub sync ops in the background right after a change committed (Stage 07B; best effort, the minute job
 * `tasks:github-sync` is the safety net). The worker is loaded lazily, so task services can call this without
 * importing the sync code (which imports them). Off in unit and integration tests, which run the worker themselves.
 */
export function kickSyncOps(delayMs = 0): void {
  if (process.env.VITEST || !readGithubAppConfig()) return
  const run = () =>
    import('./sync-worker')
      .then((worker) => worker.kickSyncWorker())
      .catch((error) => createLogger('github').warn('GitHub sync kick failed', safeErrorFields(error)))
  // An op queued with a delay (typing in a title or description) runs once it is due, not at the next minute tick.
  if (delayMs > 0) setTimeout(run, delayMs).unref?.()
  else void run()
}
