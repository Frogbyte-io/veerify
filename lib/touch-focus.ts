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
 * For `@open-auto-focus` of a reka-ui SheetContent, PopoverContent or DialogContent: on touch screens it skips
 * reka-ui's move of focus to the first field, so no field is focused and the keyboard stays closed. Focus is still
 * trapped in the content and Escape still closes it.
 */
export function keepKeyboardClosed(event: Event): void {
  if (isTouchScreen()) event.preventDefault()
}
