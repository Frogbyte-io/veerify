/**
 * One loader for the per-project lists of the Tasks pages (people, labels, epics, areas), shared by `/tasks`
 * (`pages/tasks/index.vue`) and `tasksPageMixin`, so their caching, stale-answer rules and resets stay in step (#283).
 *
 * A list `name` lives in five fields of the host component: `<name>` (the items), `<name>For` (the key they were
 * loaded for), `<name>Request` (bumped per load: only the latest answer applies), `<name>Loading` and `<name>Error`.
 */

// Options API hosts have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

export type ScopedListOptions<T> = {
  /** What the list is for (a project id, or several joined); the answer is kept under it. */
  key: string
  /** Reads the list. */
  read: () => Promise<T[]>
  /** Whether `key` is still what the host shows; an answer for another one is dropped. Default: always. */
  current?: () => boolean
  /** Read even when the list is already loaded for `key` (a refresh after a change). Default: false. */
  force?: boolean
  /** Shown in `<name>Error` when the read fails; without one a failure keeps the items already shown. */
  errorMessage?: (err: unknown) => string
}

/** The empty fields of a scoped list, for a host's `data()`. */
export function scopedListData<N extends string>(name: N) {
  return {
    [name]: [],
    [`${name}For`]: null,
    [`${name}Request`]: 0,
    [`${name}Loading`]: false,
    [`${name}Error`]: '',
  } as Record<N, unknown[]> &
    Record<`${N}For`, string | null> &
    Record<`${N}Request`, number> &
    Record<`${N}Loading`, boolean> &
    Record<`${N}Error`, string>
}

/**
 * Loads `name` for `key`, unless it is already loaded for it without an error (and not `force`). Only the latest
 * request applies, and only while `current()` holds; a failure sets `<name>Error` (with `errorMessage`) or keeps the
 * items already shown. Answers what happened: `loaded` (or already there), `stale` (dropped) or `failed`.
 */
export async function loadScopedList<T>(
  host: Host,
  name: string,
  options: ScopedListOptions<T>
): Promise<'loaded' | 'stale' | 'failed'> {
  const { key, read, current = () => true, force = false, errorMessage } = options
  const request = ++host[`${name}Request`]
  if (!force && host[`${name}For`] === key && !host[`${name}Error`]) {
    // A read for another key still running must not replace these.
    host[`${name}Loading`] = false
    return 'loaded'
  }
  host[`${name}Loading`] = true
  host[`${name}Error`] = ''
  const latest = () => request === host[`${name}Request`]
  try {
    const items = await read()
    if (!latest() || !current()) return 'stale'
    host[name] = items
    host[`${name}For`] = key
    return 'loaded'
  } catch (err) {
    if (!latest() || !current()) return 'stale'
    if (errorMessage) host[`${name}Error`] = errorMessage(err)
    return 'failed'
  } finally {
    if (latest()) host[`${name}Loading`] = false
  }
}

/**
 * Forgets what `names` were loaded for (the next load reads again). With `cancel`, answers still on their way are
 * dropped too (another workspace); with `clear`, the items go as well (another project: its choices do not apply).
 */
export function resetScopedLists(
  host: Host,
  names: readonly string[],
  { cancel = false, clear = false }: { cancel?: boolean; clear?: boolean } = {}
): void {
  for (const name of names) {
    host[`${name}For`] = null
    if (clear) host[name] = []
    if (cancel) {
      host[`${name}Request`]++
      host[`${name}Loading`] = false
    }
  }
}
