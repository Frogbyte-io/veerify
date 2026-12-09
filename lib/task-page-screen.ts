/** Phones get bottom sheets and full-screen task details; wider screens popovers, dialogs and a side panel. */
export const PHONE_QUERY = '(max-width: 639px)'

export function isPhoneScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY).matches
    : false
}
