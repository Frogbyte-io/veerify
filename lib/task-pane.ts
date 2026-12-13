/**
 * The Tasks page's task pane (#230, Stage A): docked next to the list from 1024px, resizable, compact when narrow,
 * hidden on request. What the pane shows (its fields and sections) and its width are remembered in this browser.
 */

/** The pane docks next to the list from this width (the `lg` breakpoint); below it the task opens in a sheet. */
export const PANE_DOCK_MEDIA_QUERY = '(min-width: 1024px)'

/** Width the pane opens at the first time. */
export const PANE_DEFAULT_WIDTH = 420
/** The narrowest and widest a drag or the keyboard can make it. */
export const PANE_MIN_WIDTH = 260
export const PANE_MAX_WIDTH = 760
/** Narrower than this the pane shows the compact view (title, status, assignees, due, Done, Open). */
export const PANE_COMPACT_BELOW = 360
/** A drag that ends narrower than this hides the pane. */
export const PANE_HIDE_BELOW = 240
/** The list keeps at least this much width next to the pane (its header and filter chips need it). */
export const PANE_LIST_MIN_WIDTH = 480
/** The pane docks only when the list and the narrowest pane both fit; otherwise the task opens in a sheet. */
export const PANE_DOCK_MIN_ROOM = PANE_LIST_MIN_WIDTH + PANE_MIN_WIDTH
/** One arrow key press on the resize handle. */
export const PANE_KEY_STEP = 16

/**
 * The pane's chips and sections, in the order shown; each can be switched off (Choose fields…). Stage 12L: status,
 * assignees, due and priority are chips under the title, epic, area and labels one muted line below them; then the
 * description, Needs / Unlocks, the checklist (12B) and comments. Start date, GitHub details, the Agent section (12C:
 * ⋯ → Copy agent prompt in the panel, #287) and activity are in the full view only.
 */
export const PANE_PARTS = [
  { key: 'status', label: 'Status' },
  { key: 'assignees', label: 'Assignees' },
  { key: 'due', label: 'Due date' },
  { key: 'priority', label: 'Priority' },
  { key: 'epic', label: 'Epic' },
  { key: 'area', label: 'Area' },
  { key: 'labels', label: 'Labels' },
  { key: 'description', label: 'Description' },
  { key: 'dependencies', label: 'Needs / Unlocks' },
  { key: 'checklist', label: 'Checklist' },
  { key: 'comments', label: 'Comments' },
] as const

export type PanePart = (typeof PANE_PARTS)[number]['key']

/** What the compact pane shows of the fields (title, Done and Open aside). */
export const PANE_COMPACT_PARTS: PanePart[] = ['status', 'assignees', 'due']

/** Parts a personal task does not have (no people, epics or labels). */
const PROJECT_ONLY_PARTS = new Set<string>(['assignees', 'epic', 'labels'])

/** Choose fields…'s switches for a task. */
export function panePartsFor(personal: boolean) {
  return personal ? PANE_PARTS.filter((part) => !PROJECT_ONLY_PARTS.has(part.key)) : [...PANE_PARTS]
}

/**
 * Stored prefs version. 1 (no `v`, #230): parts description, status, assignees, priority, due, labels, epic, github,
 * dependencies, comments. 2 (Stage 12L): the same keys without `github` (the panel no longer shows GitHub details;
 * its issue button stays in the header). Every other key kept its meaning, so a part someone switched off stays off.
 */
const PREFS_VERSION = 2

/** Parts each stored version had that later versions retired: dropped when an older value is read. */
const RETIRED_PARTS: Record<number, string[]> = { 1: ['github'] }

/**
 * A stored `off` list (written by prefs version `version`; no `v` is 1) in today's keys: retired parts dropped,
 * unknown values ignored, each part once.
 */
export function migratePaneOff(off: unknown, version: number = PREFS_VERSION): PanePart[] {
  if (!Array.isArray(off)) return []
  const retired = new Set(
    Object.entries(RETIRED_PARTS).flatMap(([since, parts]) => (version <= Number(since) ? parts : []))
  )
  const keys = off.filter((key): key is PanePart => typeof key === 'string' && !retired.has(key) && PART_KEYS.has(key))
  return [...new Set(keys)]
}

export interface PanePrefs {
  /** The pane's width in px, as last set. */
  width: number
  /** Hidden with Hide pane, or dragged closed. */
  hidden: boolean
  /** Parts switched off in Choose fields…. */
  off: PanePart[]
}

const STORAGE_KEY = 'veerify.tasks.pane'
const PART_KEYS = new Set<string>(PANE_PARTS.map((part) => part.key))

export function defaultPanePrefs(): PanePrefs {
  return { width: PANE_DEFAULT_WIDTH, hidden: false, off: [] }
}

/** Keeps a stored width inside the limits; anything unreadable is the default. */
export function clampPaneWidth(width: unknown): number {
  const value = typeof width === 'number' && Number.isFinite(width) ? Math.round(width) : PANE_DEFAULT_WIDTH
  return Math.min(PANE_MAX_WIDTH, Math.max(PANE_MIN_WIDTH, value))
}

/** Reads stored prefs, dropping anything that does not fit (an old or hand-edited value). */
export function parsePanePrefs(raw: string | null | undefined): PanePrefs {
  const prefs = defaultPanePrefs()
  if (!raw) return prefs
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return prefs
  }
  if (!value || typeof value !== 'object') return prefs
  const stored = value as Record<string, unknown>
  prefs.width = clampPaneWidth(stored.width)
  prefs.hidden = stored.hidden === true
  const version = typeof stored.v === 'number' && Number.isInteger(stored.v) ? stored.v : 1
  prefs.off = migratePaneOff(stored.off, version)
  return prefs
}

export function loadPanePrefs(): PanePrefs {
  try {
    return parsePanePrefs(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    // Storage unavailable (private window, blocked site data): the defaults, every time.
    return defaultPanePrefs()
  }
}

export function savePanePrefs(prefs: PanePrefs): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: PREFS_VERSION,
        width: clampPaneWidth(prefs.width),
        hidden: prefs.hidden,
        off: migratePaneOff(prefs.off),
      })
    )
  } catch {
    // Not remembered; the pane still works for this visit.
  }
}

/** Whether `room` (the width the list and the pane share, 0 when not measured) fits both: null until measured. */
export function paneFits(room: number): boolean | null {
  if (!Number.isFinite(room) || room <= 0) return null
  return room >= PANE_DOCK_MIN_ROOM
}

/**
 * The width the pane is drawn at: the chosen width, narrowed so the list keeps `PANE_LIST_MIN_WIDTH` of the `room`
 * both share, and never under the minimum (the list then gets what is left).
 */
export function fittedPaneWidth(width: number, room: number): number {
  const chosen = clampPaneWidth(width)
  if (!Number.isFinite(room) || room <= 0) return chosen
  return Math.max(PANE_MIN_WIDTH, Math.min(chosen, room - PANE_LIST_MIN_WIDTH))
}

/**
 * The width during a drag that started at `startWidth` with the pointer at `startX` (the handle is on the pane's left
 * edge, so moving left widens it). Below the hide threshold it still follows the pointer, so the pane can show that
 * letting go hides it.
 */
export function draggedPaneWidth(startWidth: number, startX: number, x: number): number {
  const width = Math.round(startWidth + (startX - x))
  return Math.min(PANE_MAX_WIDTH, Math.max(PANE_HIDE_BELOW - 60, width))
}

/** The key of the task next to `current` in `keys` (the list's visible order); the first or last when none is. */
export function stepTaskKey(keys: string[], current: string, step: 1 | -1): string {
  if (!keys.length) return ''
  const index = keys.indexOf(current)
  if (index < 0) return step > 0 ? keys[0] : keys[keys.length - 1]
  return keys[Math.min(keys.length - 1, Math.max(0, index + step))]
}

/** The key went to something being typed in (text fields, selects, editable text): the list leaves it alone. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element || typeof element.closest !== 'function') return false
  if (element.isContentEditable) return true
  const tag = element.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (element.getAttribute('type') || 'text').toLowerCase()
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type)
  }
  return false
}
