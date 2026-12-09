/**
 * Task saves run one PATCH at a time across the task page, the Tasks page's detail panel, timeline date drags and
 * People board reassignments: a page or panel that reads a task first waits for a save still queued from an earlier
 * visit, so it never shows the value from before that save (`current` is the end of the queue).
 *
 * Every queued save has a deadline (`TASK_SAVE_TIMEOUT_MS`): a request that never settles is aborted and fails with
 * `TaskSaveTimeoutError`, so the queue always moves on and later saves and reads are never blocked until a reload.
 * A timed-out PATCH may still have reached the server; callers show it as failed and re-read the task.
 *
 * Writers that do not queue: bulk quick actions (`POST /api/tasks/bulk`, their own write tracking and Undo), moves
 * between projects (a new task key, the old one is gone) and comments (their own rows, not task fields).
 */
export const taskSaveQueue: { current: Promise<unknown> } = { current: Promise.resolve() }

export const TASK_SAVE_TIMEOUT_MS = 20_000

export class TaskSaveTimeoutError extends Error {
  /** Read by `apiErrorMessage`, so toasts say what happened. */
  statusMessage = 'The save took too long and was stopped. Try again.'

  constructor() {
    super('Task save timed out')
    this.name = 'TaskSaveTimeoutError'
  }
}

/** Runs `run` with a signal that aborts at the deadline; rejects with TaskSaveTimeoutError then, even if `run` hangs. */
export function withSaveDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = TASK_SAVE_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new TaskSaveTimeoutError())
    }, timeoutMs)
  })
  return Promise.race([run(controller.signal), deadline]).finally(() => clearTimeout(timer))
}

/**
 * Queues a task write behind every earlier one and runs it with a deadline. The queue moves on when it settles,
 * whether it succeeded, failed or timed out. Pass `signal` to `$fetch` so a timed-out request is cancelled.
 */
export function queueTaskSave<T>(
  run: (signal: AbortSignal) => Promise<T>,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  const previous = taskSaveQueue.current
  let release!: () => void
  taskSaveQueue.current = new Promise<void>((resolve) => (release = resolve))
  return (async () => {
    try {
      // Earlier saves have their own deadline, so this wait always ends; their failure is theirs to report.
      await previous.catch(() => {})
      return await withSaveDeadline(run, options.timeoutMs)
    } finally {
      release()
    }
  })()
}
