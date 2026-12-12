/**
 * Personal navigation preferences: which sidebar entries a user hides and which pages they pin to the
 * phone tab bar. Stored per user in `user.settings.navigation` (`/api/user/navigation`), so they follow
 * the user across devices and projects. Visibility rules (`lib/sidebar-nav.ts`) still apply first: a
 * preference can only hide an entry, never show one the project or role does not allow.
 *
 * Keys: an item's URL, except collapsible groups (Marketing), which are hidden as a whole with
 * `group:<id>`. Hidden entries stay reachable from the command palette.
 */
import { MY_TASKS_URL, PROJECT_TASKS_URL, type SidebarNavGroup, type SidebarNavItem } from '~/lib/sidebar-nav'

/** Tool tabs before the More tab. */
export const MAX_MOBILE_TABS = 6

/** Never hidden, so the way back to these preferences is always in the menu. */
export const LOCKED_NAV_KEYS: readonly string[] = ['/settings']

export interface NavPreferences {
  /** Keys of hidden entries (item URLs, `group:<id>` for collapsible groups). */
  hidden: string[]
  /** URLs pinned to the phone tab bar, in order; `null` = the automatic choice. */
  mobileTabs: string[] | null
}

export function defaultNavPreferences(): NavPreferences {
  return { hidden: [], mobileTabs: null }
}

export function groupNavKey(group: Pick<SidebarNavGroup, 'id'>): string {
  return `group:${group.id}`
}

export interface CustomizableNavEntry {
  key: string
  title: string
  icon: string
  locked: boolean
}

export interface CustomizableNavGroup {
  id: string
  label: string
  entries: CustomizableNavEntry[]
}

/** What the settings page lists: one entry per item, one per collapsible group. */
export function customizableNavGroups(groups: readonly SidebarNavGroup[]): CustomizableNavGroup[] {
  return groups.map((group) => ({
    id: group.id,
    label: group.label,
    entries: group.collapsible
      ? [
          {
            key: groupNavKey(group),
            title: group.label,
            icon: group.icon || 'lucide:folder',
            locked: false,
          },
        ]
      : group.items.map((item) => ({
          key: item.url,
          title: item.title,
          icon: item.icon,
          locked: LOCKED_NAV_KEYS.includes(item.url),
        })),
  }))
}

export function hideableNavKeys(groups: readonly SidebarNavGroup[]): Set<string> {
  return new Set(
    customizableNavGroups(groups)
      .flatMap((group) => group.entries)
      .filter((entry) => !entry.locked)
      .map((entry) => entry.key)
  )
}

/** Pages that can be a tab: any entry without a query string (tabs light up by path), or one marked `tab`. */
export function tabbableNavItems(groups: readonly SidebarNavGroup[]): SidebarNavItem[] {
  return groups.flatMap((group) => group.items).filter((item) => !item.url.includes('?') || item.tab)
}

/**
 * Stage 12E split the You group's Tasks (`/tasks`) into My tasks (same URL) and the project group's Tasks. Stored
 * preferences from before (no `tasksSplit`) that hid Tasks hid both: the new entry is hidden too. Every save stores
 * `tasksSplit`, so this runs until the person's next save only.
 */
export function migrateHiddenNavKeys(raw: Record<string, unknown>, hidden: string[]): string[] {
  if (raw.tasksSplit === true || !hidden.includes(MY_TASKS_URL) || hidden.includes(PROJECT_TASKS_URL)) return hidden
  return [...hidden, PROJECT_TASKS_URL]
}

/** Drops unknown, locked and duplicate keys; keeps at most `MAX_MOBILE_TABS` tabs. */
export function normalizeNavPreferences(raw: unknown, groups: readonly SidebarNavGroup[]): NavPreferences {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const hideable = hideableNavKeys(groups)
  const tabbable = new Set(tabbableNavItems(groups).map((item) => item.url))
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [])
  const hidden = migrateHiddenNavKeys(value, [...new Set(strings(value.hidden))]).filter((key) => hideable.has(key))
  const mobileTabs = Array.isArray(value.mobileTabs)
    ? [...new Set(strings(value.mobileTabs))].filter((url) => tabbable.has(url)).slice(0, MAX_MOBILE_TABS)
    : null
  return { hidden, mobileTabs }
}

/** Removes hidden entries from already visible groups; groups left empty are dropped. */
export function applyNavPreferences(
  groups: readonly SidebarNavGroup[],
  prefs: Pick<NavPreferences, 'hidden'> | null | undefined
): SidebarNavGroup[] {
  const hidden = new Set(prefs?.hidden || [])
  if (hidden.size === 0) return [...groups]
  return groups
    .filter((group) => !hidden.has(groupNavKey(group)))
    .map((group) => ({
      ...group,
      items: group.collapsible
        ? group.items
        : group.items.filter((item) => LOCKED_NAV_KEYS.includes(item.url) || !hidden.has(item.url)),
    }))
    .filter((group) => group.items.length > 0)
}

/** `useState` key of the current user's preferences, filled by `plugins/user-context.server.ts`. */
export const NAV_PREFERENCES_STATE_KEY = 'navPreferences'

/** Shows a hidden entry or hides a shown one; locked keys never change. */
export function toggleHiddenKey(hidden: readonly string[], key: string): string[] {
  if (LOCKED_NAV_KEYS.includes(key)) return [...hidden]
  return hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]
}

/** Moves the tab at `from` to `to`; the others keep their order. */
export function moveTab<T>(tabs: readonly T[], from: number, to: number): T[] {
  const next = [...tabs]
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/** Adds a page as the last tab (once, and only while there is room). */
export function addTab(tabs: readonly string[], url: string): string[] {
  if (tabs.includes(url) || tabs.length >= MAX_MOBILE_TABS) return [...tabs]
  return [...tabs, url]
}

/** The slot whose centre is nearest to `position` (one axis: x for the bar, y for the rail). */
export function nearestSlot(position: number, centers: readonly number[]): number {
  let best = 0
  for (let i = 1; i < centers.length; i += 1) {
    if (Math.abs(centers[i] - position) < Math.abs(centers[best] - position)) best = i
  }
  return best
}

/**
 * The list to store after an edit of the tabs shown: pins this project cannot show (a tool that is off
 * here, a hidden page) are kept after them, so editing in one project does not drop them everywhere.
 * The shown tabs win when the list is over the limit.
 */
export function withUnavailableTabs(
  edited: readonly string[],
  stored: readonly string[] | null | undefined,
  shown: readonly string[]
): string[] {
  const kept = (stored || []).filter((url) => !shown.includes(url) && !edited.includes(url))
  return [...edited, ...kept].slice(0, MAX_MOBILE_TABS)
}
