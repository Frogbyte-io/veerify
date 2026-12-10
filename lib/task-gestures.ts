/**
 * Touch gestures on task rows and cards (Stage 09B), as pure functions so the thresholds are tested in one place:
 * swipe right for Done, swipe left for Assign, long press for the action sheet, pull down to refresh.
 */

/**
 * The boards' touch drag delay (Sortable `delay`, touch only). Once a card has been held this long, any movement
 * starts a drag, so a long press is given up on the first movement after it.
 */
export const BOARD_TOUCH_DRAG_DELAY_MS = 200

/**
 * The class a board (Sortable `chosenClass`) puts on a card it has picked up for dragging: from then on any movement
 * drags it, so the card gives up its long press. A single class (Sortable toggles one); the card styles it.
 */
export const TASK_CARD_CHOSEN_CLASS = 'task-card-chosen'

/** Window event a board sends when a card drag really starts (not just a held card): long presses stop. */
export const TASK_DRAG_START = 'veerify:task-drag-start'

/** Movement before a touch decides between a horizontal swipe and a vertical scroll. */
export const AXIS_LOCK_PX = 10
/** A long press: held this long without moving more than `LONG_PRESS_SLOP_PX`. */
export const LONG_PRESS_MS = 500
export const LONG_PRESS_SLOP_PX = 8
/** A swipe commits past min(120 px, 35 % of the row): right for Done, left for Assign. Shorter swipes spring back. */
export const SWIPE_COMMIT_MAX_PX = 120
export const SWIPE_COMMIT_RATIO = 0.35
/** How long a released row takes to settle (ms; none with reduced motion). */
export const SWIPE_SETTLE_MS = 150
/** Pull to refresh: the indicator follows at half the finger's distance and commits at this many pixels. */
export const PULL_COMMIT_PX = 64
export const PULL_MAX_PX = 96

export type SwipeAxis = 'x' | 'y' | null

/** null until the finger has moved `AXIS_LOCK_PX`; then 'x' only when clearly horizontal, else 'y' (scrolling). */
export function swipeAxis(dx: number, dy: number): SwipeAxis {
  if (Math.hypot(dx, dy) < AXIS_LOCK_PX) return null
  return Math.abs(dx) > 1.5 * Math.abs(dy) ? 'x' : 'y'
}

export type SwipeOutcome = 'done' | 'assign' | 'cancel'

/** Pixels a swipe must travel on a row `width` pixels wide to commit (Infinity for an unmeasured row). */
export function swipeCommitDistance(width: number): number {
  return width > 0 ? Math.min(SWIPE_COMMIT_MAX_PX, width * SWIPE_COMMIT_RATIO) : Infinity
}

/** What releasing a horizontal swipe of `dx` pixels on a row `width` pixels wide does. */
export function swipeOutcome(dx: number, width: number): SwipeOutcome {
  // An unmeasured row (width 0) never commits.
  const distance = swipeCommitDistance(width)
  if (dx >= distance) return 'done'
  if (dx <= -distance) return 'assign'
  return 'cancel'
}

/** How far the row follows the finger: freely up to the width, and only left when `canLeft`. */
export function swipeOffset(dx: number, width: number, canLeft = true): number {
  const limit = Math.max(width, 0)
  return Math.max(canLeft ? -limit : 0, Math.min(limit, dx))
}

/** Whether a press moved too far to count as a long press. */
export function longPressMoved(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > LONG_PRESS_SLOP_PX
}

/** The pull indicator's offset for a finger `dy` pixels down from where it started (rubber-banded, capped). */
export function pullDistance(dy: number): number {
  return Math.min(PULL_MAX_PX, Math.max(0, dy / 2))
}

export function pullCommits(distance: number): boolean {
  return distance >= PULL_COMMIT_PX
}

/** Whether the viewer asked for less motion (no transitions on rows and the pull indicator). */
export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}
