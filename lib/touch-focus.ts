/**
 * Pickers (a list with a search field) in sheets, popovers and dialogs focus their search when they open. On a touch
 * screen that opens the on-screen keyboard, which covers the list the person came to tap. These helpers keep the
 * keyboard closed until the person taps the search field themselves.
 */
export const TOUCH_QUERY = '(pointer: coarse)'

export function isTouchScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(TOUCH_QUERY).matches
    : false
}

/**
 * For `@open-auto-focus` of a reka-ui SheetContent, PopoverContent or DialogContent: on touch screens the content
 * itself takes focus (reka-ui does that when the event is prevented) instead of its first field.
 */
export function keepKeyboardClosed(event: Event): void {
  if (isTouchScreen()) event.preventDefault()
}
