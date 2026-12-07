/**
 * Whether the user has anything to do with Tasks at all: Tasks is on in some project they can open, in any
 * workspace, or they already have personal tasks. The sidebar's My tasks and Personal tasks need it.
 *
 * One small request (`GET /api/tasks/mine?project=personal&limit=1`: its `projects` lists every project with
 * Tasks on, its `tasks` holds at most one personal task), shared by callers while it is in flight.
 */
import { reactive } from 'vue'

export const tasksPresence = reactive({ anywhere: false })

let pending: Promise<void> | null = null

/** The user now has a personal task: show the entries, and let no older answer still in flight hide them. */
export function markTasksPresent(): void {
  pending = null
  tasksPresence.anywhere = true
}

export function loadTasksPresence(options: { force?: boolean } = {}): Promise<void> {
  if (pending && !options.force) return pending
  const fetchMine = $fetch as unknown as (
    url: string,
    init: { query: Record<string, string> }
  ) => Promise<{ data?: { tasks?: unknown[]; projects?: unknown[] } }>
  const request = fetchMine('/api/tasks/mine', { query: { project: 'personal', limit: '1' } })
    .then((response) => {
      if (pending !== request) return
      tasksPresence.anywhere = Boolean(response?.data?.projects?.length || response?.data?.tasks?.length)
    })
    .catch(() => {
      // Keep the last answer; the entries simply stay as they were.
    })
    .finally(() => {
      // Settled: the next call asks again (a remount or a Tools change must not reuse an old answer).
      if (pending === request) pending = null
    })
  pending = request
  return request
}
