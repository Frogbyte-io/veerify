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
  // `run` is called inside a promise, so a synchronous throw goes through the same cleanup as a rejection.
  const running = Promise.resolve().then(() => run(controller.signal))
  return Promise.race([running, deadline]).finally(() => clearTimeout(timer))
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

/**
 * The server's clock as last seen (`Date` header of a task answer) minus ours, in ms; null until one was seen. Lets a
 * save carry its deadline in the server's clock, so a request held up on the way (a proxy) cannot start a fresh
 * deadline when it arrives.
 */
export const serverClock: { offset: number | null } = { offset: null }

/** ofetch `onResponse` hook: learns the server clock from the answer's `Date` header. */
export function noteServerClock({ response }: { response?: { headers?: Headers } }): void {
  const date = Date.parse(response?.headers?.get?.('date') || '')
  if (Number.isFinite(date)) serverClock.offset = date - Date.now()
}

/**
 * Headers for a queued task PATCH, made when it is sent: its timeout, and (once the server clock is known) its
 * deadline in the server's clock. The server refuses the save (409 `SAVE_EXPIRED`) when it only gets the task lock
 * after either, so a save the client gave up never lands after a newer one.
 */
export function taskSaveHeaders(now = Date.now()): Record<string, string> {
  const headers: Record<string, string> = { 'x-veerify-save-timeout': String(TASK_SAVE_TIMEOUT_MS) }
  if (serverClock.offset !== null) {
    headers['x-veerify-save-deadline'] = String(Math.round(now + serverClock.offset + TASK_SAVE_TIMEOUT_MS))
  }
  return headers
}

/** What every queued task PATCH passes to `$fetch` besides its method, body and signal. */
export function taskSaveFetchOptions() {
  return { headers: taskSaveHeaders(), onResponse: noteServerClock }
}

/** A save that timed out on the client: the server may or may not have applied it, so the task is read again. */
export function isUnknownSaveOutcome(err: unknown): boolean {
  return err instanceof TaskSaveTimeoutError
}
