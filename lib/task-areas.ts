/**
 * Task areas (Stage 12G): per project, a name, a colour token and a position (Hardware, Firmware, Software…). An epic
 * has an area; a task takes its epic's (or the epic's parent's) unless it has its own. Shared by the server and the UI.
 * Plan: `docs/plans/2026-12-12-task-planning/stage-12g-areas-map.md`.
 */

export const AREA_NAME_MAX = 40
/** Areas one project may have. */
export const AREAS_PER_PROJECT = 30

/**
 * Colour tokens. Drawn from CSS variables `--area-<token>` (`assets/css/main.css`, light and dark values), so lanes
 * and dots follow the theme.
 */
export const AREA_COLORS = [
  'orange',
  'teal',
  'violet',
  'green',
  'slate',
  'pink',
  'olive',
  'blue',
  'red',
  'amber',
] as const
export type AreaColor = (typeof AREA_COLORS)[number]

export const AREA_COLOR_LABELS: Record<AreaColor, string> = {
  orange: 'Orange',
  teal: 'Teal',
  violet: 'Violet',
  green: 'Green',
  slate: 'Slate',
  pink: 'Pink',
  olive: 'Olive',
  blue: 'Blue',
  red: 'Red',
  amber: 'Amber',
}

/** The set "Add default areas" creates, in lane order. */
/** `agents`: whether an agent may be handed tasks of the area (Start in the Agent section): Firmware and Software. */
export const DEFAULT_AREAS: readonly { name: string; color: AreaColor; agents: boolean }[] = [
  { name: 'Hardware', color: 'orange', agents: false },
  { name: 'Firmware', color: 'teal', agents: true },
  { name: 'Software', color: 'violet', agents: true },
  { name: 'Mechanical', color: 'green', agents: false },
  { name: 'Ops', color: 'slate', agents: false },
]

/**
 * Whether a new area lets agents work on its tasks when nobody says: as the default area of that name (Hardware,
 * Mechanical and Ops off), else on (an area the team named itself, e.g. Backend).
 */
export function defaultAreaAgents(name: string): boolean {
  const key = areaNameKey(name)
  return DEFAULT_AREAS.find((area) => areaNameKey(area.name) === key)?.agents ?? true
}

/** A task's or epic's area as shown: the area, and where it comes from when not chosen on the item itself. */
export type EffectiveArea = {
  id: string
  name: string
  color: AreaColor
  /** `epic`: from the task's epic; `parent`: from the epic's parent epic; null: chosen on the item itself. */
  inherited: 'epic' | 'parent' | null
}

export function isAreaColor(value: unknown): value is AreaColor {
  return typeof value === 'string' && (AREA_COLORS as readonly string[]).includes(value)
}

/** A name as stored: trimmed, inner whitespace collapsed to one space. */
export function normalizeAreaName(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** The key names are unique by within a project (and the `area` filter matches by across projects). */
export function areaNameKey(value: string): string {
  return normalizeAreaName(value).toLowerCase()
}

/** A colour for a new area without one: the first token not used yet, else one picked from the name. */
export function nextAreaColor(used: readonly string[], name = ''): AreaColor {
  const free = AREA_COLORS.find((color) => !used.includes(color))
  if (free) return free
  let hash = 0
  for (const char of areaNameKey(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return AREA_COLORS[hash % AREA_COLORS.length]!
}

/** The CSS colour of a token (any unknown value falls back to the muted foreground). */
export function areaColorVar(color: string | null | undefined): string {
  return isAreaColor(color) ? `var(--area-${color})` : 'var(--muted-foreground)'
}

/** "Hardware", "Hardware · from epic", "Hardware · from parent epic". */
export function areaLabel(area: EffectiveArea | null | undefined): string {
  if (!area) return 'No area'
  if (area.inherited === 'epic') return `${area.name} · from epic`
  if (area.inherited === 'parent') return `${area.name} · from parent epic`
  return area.name
}

/** Default areas a project does not have yet (by name, ignoring case). */
export function missingDefaultAreas(
  existingNames: readonly string[]
): { name: string; color: AreaColor; agents: boolean }[] {
  const have = new Set(existingNames.map(areaNameKey))
  return DEFAULT_AREAS.filter((area) => !have.has(areaNameKey(area.name)))
}
