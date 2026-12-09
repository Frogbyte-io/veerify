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

export type VisibleViewport = { height: number; offsetTop: number; inset: number }

/**
 * Calls `onChange` with the visible viewport (`window.visualViewport`) and how much of the window it leaves out at the
 * bottom (`inset`: the on-screen keyboard on phones), now and on every resize or scroll of it. Returns the function
 * that stops watching. Without `visualViewport` it reports nothing.
 */
export function watchVisualViewport(onChange: (viewport: VisibleViewport) => void): () => void {
  if (typeof window === 'undefined' || !window.visualViewport) return () => {}
  const viewport = window.visualViewport
  const report = () =>
    onChange({
      height: viewport.height,
      offsetTop: viewport.offsetTop,
      inset: Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop),
    })
  report()
  viewport.addEventListener('resize', report)
  viewport.addEventListener('scroll', report)
  return () => {
    viewport.removeEventListener('resize', report)
    viewport.removeEventListener('scroll', report)
  }
}
