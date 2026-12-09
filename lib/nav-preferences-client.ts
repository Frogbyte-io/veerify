import type { Ref } from 'vue'
import { NAV_PREFERENCES_STATE_KEY, type NavPreferences } from '~/lib/nav-preferences'

/**
 * The signed-in user's navigation preferences, shared by the sidebar, the phone shell and Settings →
 * Appearance. `null` until known: the server render fills it (plugins/user-context.server.ts); after a
 * client-side sign-in `ensureNavPreferences()` loads it. Until then the full menu shows.
 */
export function useNavPreferences(): Ref<NavPreferences | null> {
  return useState<NavPreferences | null>(NAV_PREFERENCES_STATE_KEY, () => null)
}

let pending: Promise<void> | null = null

/** `state` is `useNavPreferences()`, taken in a component's setup or `data()` (where Nuxt context exists). */
export function ensureNavPreferences(state: Ref<NavPreferences | null>): Promise<void> {
  if (state.value || !import.meta.client) return Promise.resolve()
  if (!pending) {
    const fetchPrefs = $fetch as unknown as (url: string) => Promise<{ data?: NavPreferences }>
    pending = fetchPrefs('/api/user/navigation')
      .then((res) => {
        if (res?.data) state.value = res.data
      })
      .catch(() => {
        // Keep the full menu; the next mount tries again.
      })
      .finally(() => {
        pending = null
      })
  }
  return pending
}

/**
 * Saves go out one at a time, in order, so the server keeps the last edit even when toggles come quickly.
 * `confirmed` is what the server last returned (or the state before the first pending save).
 */
let queue: Promise<unknown> = Promise.resolve()
let pendingSaves = 0
let latestSave = 0
let confirmed: NavPreferences | null = null

/** Saves a change; the menu updates at once and goes back to the saved state if the latest save fails. */
export async function saveNavPreferences(
  state: Ref<NavPreferences | null>,
  patch: Partial<NavPreferences>
): Promise<NavPreferences> {
  if (pendingSaves === 0) confirmed = state.value
  pendingSaves += 1
  const id = ++latestSave
  state.value = { hidden: [], mobileTabs: null, ...(state.value || {}), ...patch }
  const save = $fetch as unknown as (
    url: string,
    options: { method: string; body: Partial<NavPreferences> }
  ) => Promise<{ data: NavPreferences }>
  const request = queue.then(() => save('/api/user/navigation', { method: 'PUT', body: patch }))
  queue = request.catch(() => {})
  try {
    const res = await request
    confirmed = res.data
    // A later edit is already shown and queued: its response settles the state.
    if (id === latestSave) state.value = res.data
    return res.data
  } catch (error) {
    if (id === latestSave) state.value = confirmed
    throw error
  } finally {
    pendingSaves -= 1
  }
}
