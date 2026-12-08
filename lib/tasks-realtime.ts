/** Realtime for pages that show tasks of many projects (All projects, My tasks). */

type RealtimeLike = {
  subscribe: (
    channel: string,
    handlers: {
      onEvent?: (envelope: { type?: string; projectId?: string; userId?: string }) => void
      onSubscribeError?: (reason: string) => void
    }
  ) => () => void
}

/** A peer may hold 50 channels; leave room for the rest of the app. */
const MAX_PROJECT_CHANNELS = 20

/**
 * Calls `onChange` when tasks change in any of the projects (`project:<id>`) or in the user's personal tasks
 * (`user:<id>`, which only that user can hear). Returns the function that stops listening.
 */
export function subscribeTaskChannels(
  realtime: RealtimeLike | null | undefined,
  scope: { projectIds: string[]; userId: string | null },
  onChange: () => void
): () => void {
  if (!realtime) return () => {}
  const stops: (() => void)[] = []
  const onSubscribeError = (reason: string) => console.warn(`Could not subscribe to task updates: ${reason}`)
  for (const projectId of scope.projectIds.slice(0, MAX_PROJECT_CHANNELS)) {
    stops.push(
      realtime.subscribe(`project:${projectId}`, {
        onEvent: (envelope) => {
          if (envelope.type === 'tasks.changed' && envelope.projectId === projectId) onChange()
        },
        onSubscribeError,
      })
    )
  }
  const userId = scope.userId
  if (userId) {
    stops.push(
      realtime.subscribe(`user:${userId}`, {
        onEvent: (envelope) => {
          if (envelope.type === 'tasks.changed' && envelope.userId === userId) onChange()
        },
        onSubscribeError,
      })
    )
  }
  return () => {
    for (const stop of stops) stop()
  }
}
