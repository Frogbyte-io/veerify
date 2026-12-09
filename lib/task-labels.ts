/**
 * Task labels (Stage 08A): per project, a name and a colour. Shared by the server (validation) and the UI.
 * A chip is a coloured dot next to the name in normal text colour, so any `#rrggbb` reads in light and dark mode.
 */

export const LABEL_NAME_MAX = 50
/** Labels one project may have. */
export const LABELS_PER_PROJECT = 200
/** Labels one task may carry. */
export const LABELS_PER_TASK = 20

/** Colours the UI offers; any `#rrggbb` is stored (GitHub's colours are arbitrary). */
export const LABEL_COLORS = [
  { value: '#ef4444', name: 'Red' },
  { value: '#f97316', name: 'Orange' },
  { value: '#eab308', name: 'Yellow' },
  { value: '#84cc16', name: 'Lime' },
  { value: '#22c55e', name: 'Green' },
  { value: '#14b8a6', name: 'Teal' },
  { value: '#06b6d4', name: 'Cyan' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#6366f1', name: 'Indigo' },
  { value: '#a855f7', name: 'Purple' },
  { value: '#ec4899', name: 'Pink' },
  { value: '#64748b', name: 'Slate' },
] as const

export type TaskLabelRef = { id: string; name: string; color: string }

const COLOR_PATTERN = /^#[0-9a-f]{6}$/

/** `#RRGGBB` in any case → lower case; anything else → null. */
export function normalizeLabelColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  return COLOR_PATTERN.test(lower) ? lower : null
}

export function isLabelColor(value: unknown): boolean {
  return normalizeLabelColor(value) !== null
}

/** A name as stored: trimmed, inner whitespace collapsed to one space. */
export function normalizeLabelName(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** The key names are unique by within a project. */
export function labelNameKey(value: string): string {
  return normalizeLabelName(value).toLowerCase()
}

/** A preset colour picked from the name, so labels made from the picker get varied, stable colours. */
export function defaultLabelColor(name: string): string {
  let hash = 0
  for (const char of labelNameKey(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return LABEL_COLORS[hash % LABEL_COLORS.length]!.value
}

/** Labels sorted by name, ignoring case (the order chips, pickers and groups use). */
export function sortLabels<T extends { name: string }>(labels: T[]): T[] {
  return [...labels].sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

/**
 * How a task's labels map onto another project's labels when it moves: each follows to the target label of the same
 * name (ignoring case); the rest are dropped. Both lists in label order.
 */
export function matchLabelsByName<T extends { id: string; name: string }>(
  current: { id: string; name: string }[],
  targets: T[]
): { kept: T[]; dropped: { id: string; name: string }[] } {
  const byKey = new Map(targets.map((label) => [labelNameKey(label.name), label]))
  const kept = [
    ...new Map(
      current
        .map((label) => byKey.get(labelNameKey(label.name)))
        .filter((label): label is T => label !== undefined)
        .map((label) => [label.id, label])
    ).values(),
  ]
  const dropped = current.filter((label) => !byKey.has(labelNameKey(label.name)))
  return { kept: sortLabels(kept), dropped: sortLabels(dropped) }
}
