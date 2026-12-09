/** Phones get bottom sheets and full-screen task details; wider screens popovers, dialogs and a side panel. */
export const PHONE_QUERY = '(max-width: 639px)'

export function isPhoneScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY).matches
    : false
}

/**
 * Calls `onChange` with whether the screen is phone-sized now and whenever it crosses the breakpoint (rotation, a
 * resized window). Returns the function that stops watching.
 */
export function watchPhoneScreen(onChange: (phone: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    onChange(false)
    return () => {}
  }
  const query = window.matchMedia(PHONE_QUERY)
  const listener = (event: { matches: boolean }) => onChange(event.matches)
  onChange(query.matches)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}
