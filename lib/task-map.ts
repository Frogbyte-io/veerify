/**
 * Layout of the Map layout (Stage 12G), pure so it can be tested: lanes per area, columns by order, node positions and
 * arrow paths. The server sends what is there (`server/services/tasks/map.ts`); the components draw what this returns
 * (`components/tasks/TaskMap*.vue`). Plan: `docs/plans/2026-12-12-task-planning/stage-12g-areas-map.md`.
 */
import type { AreaColor } from '~/lib/task-areas'

/** Node width bounds: a map's nodes are as wide as its longest title needs for two lines, within these. */
export const MAP_NODE_MIN_WIDTH = 168
export const MAP_NODE_MAX_WIDTH = 236
/** The default node (the smallest: one title line, no progress bar). */
const MAP_NODE_WIDTH = MAP_NODE_MIN_WIDTH
const MAP_NODE_HEIGHT = 48
/** Space between columns and between rows of nodes. */
export const MAP_COLUMN_GAP = 36
export const MAP_ROW_GAP = 16
/** Room on the left of each lane for its name and count. */
export const MAP_GUTTER = 140
/** The gutter of a narrow map (phones): lane names wrap sooner. */
export const MAP_COMPACT_GUTTER = 100
/** How much wider than its base the gutter grows for long lane names (they wrap to two lines, then truncate). */
export const MAP_GUTTER_GROWTH = 80
export const MAP_TOP = 14

/**
 * Text metrics of a node (12px semibold title, 15px lines; 11px meta line; `px-2 py-1.5` and a border), used to size
 * nodes so their content always fits: the title is clamped to `titleLines` (at most 2) with an ellipsis.
 */
const TITLE_CHAR_PX = 6.7
/** CJK, emoji and other wide glyphs take about a full em. */
const WIDE_CHAR_PX = 12
const UPPER_CHAR_PX = 8
const WIDE_CHAR =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u

/** About how wide `text` is in a node title (px). */
function titleWidth(text: string): number {
  let width = 0
  for (const char of text.trim()) {
    width += WIDE_CHAR.test(char) ? WIDE_CHAR_PX : /\p{Lu}/u.test(char) ? UPPER_CHAR_PX : TITLE_CHAR_PX
  }
  return width
}
const TITLE_LINE_PX = 15
const META_LINE_PX = 15
const BAR_PX = 4
const ROW_GAP_PX = 3
const PADDING_X_PX = 20
const PADDING_Y_PX = 14

export type MapNodeSize = { width: number; height: number; titleLines: 1 | 2 }

export const DEFAULT_NODE_SIZE: MapNodeSize = { width: MAP_NODE_WIDTH, height: MAP_NODE_HEIGHT, titleLines: 1 }

/**
 * One size for every node of a map: wide enough for the longest title in two lines (within the bounds), two title
 * lines when any title may need them (words wrap early, so "fits on one line" keeps a margin), and room for the meta
 * line and, on epic tiles, the progress bar. Keys and counts never wrap; longer titles end in an ellipsis.
 */
export function mapNodeSize(titles: readonly string[], { bar = false }: { bar?: boolean } = {}): MapNodeSize {
  const longest = titles.reduce((max, title) => Math.max(max, titleWidth(title)), 0)
  const twoLines = Math.ceil(longest / 2) + PADDING_X_PX
  const width = Math.min(MAP_NODE_MAX_WIDTH, Math.max(MAP_NODE_MIN_WIDTH, Math.ceil(twoLines / 4) * 4))
  const titleLines = longest <= (width - PADDING_X_PX) * 0.85 ? 1 : 2
  const height = PADDING_Y_PX + titleLines * TITLE_LINE_PX + ROW_GAP_PX + META_LINE_PX + (bar ? ROW_GAP_PX + BAR_PX : 0)
  return { width, height, titleLines }
}

/** The lane of items without an area. */
export const NO_AREA_LANE = 'none'

export type MapArea = { id: string; name: string; color: AreaColor | string }
export type MapEdge = { from: string; to: string }

export type MapLane = {
  key: string
  name: string
  color: string | null
  y: number
  height: number
  done: number
  total: number
}

export type PlacedNode<T> = { id: string; x: number; y: number; column: number; item: T }

export type MapLayout<T> = {
  width: number
  height: number
  /** Room on the left of each lane for its name and count. */
  gutter: number
  /** The size of every node. */
  node: MapNodeSize
  lanes: MapLane[]
  nodes: PlacedNode<T>[]
}

/**
 * Longest-path depth of every id over `edges` (`from` before `to`): sources are 0, anything else one more than the
 * deepest thing it comes after. Edges to or from unknown ids are ignored; an edge that closes a cycle is ignored
 * (cycles cannot be stored, but an epic-level order can loop: epic A has a task before one of B and the other way).
 */
export function orderDepths(ids: readonly string[], edges: readonly MapEdge[]): Map<string, number> {
  const known = new Set(ids)
  const before = new Map<string, string[]>()
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue
    const list = before.get(edge.to) ?? []
    list.push(edge.from)
    before.set(edge.to, list)
  }
  const depth = new Map<string, number>()
  const visiting = new Set<string>()
  const visit = (id: string): number => {
    const done = depth.get(id)
    if (done !== undefined) return done
    // On the current path: this edge closes a cycle, so it does not count.
    if (visiting.has(id)) return -1
    visiting.add(id)
    let value = 0
    for (const from of before.get(id) ?? []) {
      const d = visit(from)
      if (d >= 0) value = Math.max(value, d + 1)
    }
    visiting.delete(id)
    depth.set(id, value)
    return value
  }
  for (const id of ids) visit(id)
  return depth
}

/** Lane keys in order: the areas in their order (only those used), then No area. */
function laneOrder(areas: readonly MapArea[], used: Set<string>): string[] {
  const keys = areas.map((area) => area.id).filter((id) => used.has(id))
  // Areas of other projects (linked tasks outside the project) after the project's own, by name.
  const extra = [...used].filter((key) => key !== NO_AREA_LANE && !keys.includes(key))
  if (used.has(NO_AREA_LANE)) extra.push(NO_AREA_LANE)
  return [...keys, ...extra]
}

type LaneItem<T> = {
  id: string
  lane: string
  laneName?: string
  laneColor?: string | null
  column: number
  /** Order within a column of a lane (lowest first). */
  sort: (string | number)[]
  done: number
  total: number
  item: T
}

function compareSort(a: (string | number)[], b: (string | number)[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? ''
    const y = b[i] ?? ''
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x - y
    return String(x).localeCompare(String(y))
  }
  return 0
}

/** Lane name text (12.5px semibold) and the label's padding and colour dot, in px. */
const LANE_CHAR_PX = 7.2
const LANE_LABEL_EXTRA_PX = 44

/**
 * The gutter for these lane names: the base, or wider (by up to `MAP_GUTTER_GROWTH`) so each name fits on at most two
 * lines without breaking a word. Longer names still truncate on the second line (the full name is the tooltip).
 */
export function laneGutter(names: readonly string[], base: number = MAP_GUTTER): number {
  let needed = 0
  for (const name of names) {
    const words = name.trim().split(/\s+/)
    const longestWord = Math.max(0, ...words.map((word) => word.length))
    // Two lines hold about half the name each; a word never breaks.
    const chars = Math.max(longestWord, Math.ceil(name.trim().length / 2) + 2)
    needed = Math.max(needed, Math.min(name.trim().length, chars) * LANE_CHAR_PX + LANE_LABEL_EXTRA_PX)
  }
  return Math.round(Math.min(base + MAP_GUTTER_GROWTH, Math.max(base, needed)))
}

/** Places items in lanes (rows) and columns; each lane is as tall as its fullest column. */
function placeInLanes<T>(
  items: LaneItem<T>[],
  areas: readonly MapArea[],
  node: MapNodeSize,
  baseGutter: number = MAP_GUTTER
): MapLayout<T> {
  const columnWidth = node.width + MAP_COLUMN_GAP
  const rowHeight = node.height + MAP_ROW_GAP
  const used = new Set(items.map((item) => item.lane))
  const order = laneOrder(areas, used)
  const laneName = (key: string) =>
    key === NO_AREA_LANE
      ? 'No area'
      : (areas.find((candidate) => candidate.id === key)?.name ??
        items.find((item) => item.lane === key)?.laneName ??
        'Area')
  const gutter = laneGutter(order.map(laneName), baseGutter)
  const lanes: MapLane[] = []
  const nodes: PlacedNode<T>[] = []
  let row = 0
  let columns = 0
  for (const key of order) {
    const inLane = items
      .filter((item) => item.lane === key)
      .sort((a, b) => a.column - b.column || compareSort(a.sort, b.sort))
    const slots = new Map<number, number>()
    let rows = 1
    for (const entry of inLane) {
      const slot = slots.get(entry.column) ?? 0
      slots.set(entry.column, slot + 1)
      rows = Math.max(rows, slot + 1)
      columns = Math.max(columns, entry.column + 1)
      nodes.push({
        id: entry.id,
        column: entry.column,
        x: gutter + entry.column * columnWidth,
        y: MAP_TOP + (row + slot) * rowHeight + MAP_ROW_GAP / 2,
        item: entry.item,
      })
    }
    const area = areas.find((candidate) => candidate.id === key)
    const first = inLane[0]
    lanes.push({
      key,
      name: laneName(key),
      color: key === NO_AREA_LANE ? null : (area?.color ?? first?.laneColor ?? null),
      y: MAP_TOP + row * rowHeight - 6,
      height: rows * rowHeight,
      done: inLane.reduce((sum, entry) => sum + entry.done, 0),
      total: inLane.reduce((sum, entry) => sum + entry.total, 0),
    })
    row += rows
  }
  return {
    width: gutter + Math.max(columns, 1) * columnWidth + 20,
    height: MAP_TOP + Math.max(row, 1) * rowHeight + 10,
    gutter,
    node,
    lanes,
    nodes,
  }
}

// ---------- project map ----------

export type ProjectMapEpic = {
  id: string
  key: string
  number: number
  title: string
  parentEpicId: string | null
  area: { id: string; name: string; color: string } | null
  counts: Record<string, number>
  total: number
}

export type ProjectMapTile =
  | { kind: 'epic'; epic: ProjectMapEpic; done: number; total: number; parentTitle: string | null }
  | { kind: 'loose'; areaId: string | null; open: number }

/**
 * The project map: open epics in their area's lane, in columns by the suggested order (`edges` between epics), child
 * epics right after their parent's siblings; one dashed "No epic yet" tile per area with open tasks without an epic,
 * after the lane's epics.
 */
export function layoutProjectMap(input: {
  areas: readonly MapArea[]
  epics: readonly ProjectMapEpic[]
  edges: readonly MapEdge[]
  loose: readonly { areaId: string | null; open: number }[]
  gutter?: number
}): MapLayout<ProjectMapTile> {
  const ids = input.epics.map((epic) => epic.id)
  const depth = orderDepths(ids, input.edges)
  const byId = new Map(input.epics.map((epic) => [epic.id, epic]))
  const items: LaneItem<ProjectMapTile>[] = input.epics.map((epic) => {
    const parent = epic.parentEpicId ? byId.get(epic.parentEpicId) : undefined
    const done = epic.counts.done ?? 0
    return {
      id: epic.id,
      lane: epic.area?.id ?? NO_AREA_LANE,
      laneName: epic.area?.name,
      laneColor: epic.area?.color,
      column: depth.get(epic.id) ?? 0,
      // Siblings together: a child sorts right after its parent.
      sort: [parent ? parent.number : epic.number, parent ? 1 : 0, epic.number],
      done,
      total: epic.total,
      item: { kind: 'epic', epic, done, total: epic.total, parentTitle: parent?.title ?? null },
    }
  })
  const lastColumn = new Map<string, number>()
  for (const item of items) lastColumn.set(item.lane, Math.max(lastColumn.get(item.lane) ?? -1, item.column))
  for (const entry of input.loose) {
    if (!entry.open) continue
    const lane = entry.areaId ?? NO_AREA_LANE
    items.push({
      id: `loose:${lane}`,
      lane,
      column: (lastColumn.get(lane) ?? -1) + 1,
      sort: [Number.MAX_SAFE_INTEGER],
      done: 0,
      total: entry.open,
      item: { kind: 'loose', areaId: entry.areaId, open: entry.open },
    })
  }
  const size = mapNodeSize([...input.epics.map((epic) => epic.title), 'No epic yet'], { bar: true })
  return placeInLanes(items, input.areas, size, input.gutter)
}

// ---------- epic map ----------

export type EpicMapNode = {
  id: string
  key: string
  title: string
  status: string
  readiness: string | null
  epicId: string | null
  area: { id: string; name: string; color: string } | null
}

export type EpicMapLayout<T> = MapLayout<T & { external: boolean }> & {
  /** Tasks of the epic without any link among the shown tasks: the "Not connected yet" tray. */
  tray: T[]
  /** The edges whose ends are both placed. */
  edges: MapEdge[]
}

function keyNumber(key: string): number {
  const match = /-(\d+)$/.exec(key)
  return match ? Number(match[1]) : 0
}

/**
 * The epic map: tasks with a link among the shown ones (the epic's and linked ones outside it) in columns by
 * dependency depth inside their area's lane; the epic's tasks without one go to the tray.
 */
export function layoutEpicMap<T extends EpicMapNode>(input: {
  areas: readonly MapArea[]
  tasks: readonly T[]
  external: readonly T[]
  edges: readonly MapEdge[]
  gutter?: number
}): EpicMapLayout<T> {
  const all = [
    ...input.tasks.map((task) => ({ ...task, external: false })),
    ...input.external.map((task) => ({ ...task, external: true })),
  ]
  const ids = new Set(all.map((node) => node.id))
  const edges = input.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to)
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]))
  const connected = all.filter((node) => linked.has(node.id))
  const depth = orderDepths(
    connected.map((node) => node.id),
    edges
  )
  const layout = placeInLanes(
    connected.map((node) => ({
      id: node.id,
      lane: node.area?.id ?? NO_AREA_LANE,
      laneName: node.area?.name,
      laneColor: node.area?.color,
      column: depth.get(node.id) ?? 0,
      sort: [node.external ? 1 : 0, keyNumber(node.key), node.key],
      done: node.external ? 0 : node.status === 'done' ? 1 : 0,
      total: node.external ? 0 : 1,
      item: node,
    })),
    input.areas,
    mapNodeSize(connected.map((node) => node.title)),
    input.gutter
  )
  return {
    ...layout,
    tray: input.tasks.filter((task) => !linked.has(task.id)),
    edges,
  }
}

// ---------- drawing ----------

/** An arrow from the right edge of `from` to the left edge of `to`, as a smooth curve (SVG path). */
export function edgePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  node: Pick<MapNodeSize, 'width' | 'height'> = DEFAULT_NODE_SIZE
): string {
  const x1 = from.x + node.width
  const y1 = from.y + node.height / 2
  const x2 = to.x
  const y2 = to.y + node.height / 2
  const dx = Math.max(30, (x2 - x1) / 2)
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2 - 6},${y2}`
}

/** The look of a task node: done, in progress (also review), waiting, ready, blocked, or plain (backlog). */
export type MapNodeState = 'done' | 'progress' | 'waiting' | 'ready' | 'blocked' | 'idle'

export function mapNodeState(status: string, readiness: string | null): MapNodeState {
  if (status === 'done') return 'done'
  if (status === 'in_progress' || status === 'review') return 'progress'
  if (status === 'waiting') return 'waiting'
  if (readiness === 'blocked') return 'blocked'
  if (readiness === 'ready') return 'ready'
  return 'idle'
}

export const MAP_NODE_STATE_LABELS: Record<MapNodeState, string> = {
  done: 'Done',
  progress: 'In progress',
  waiting: 'Waiting',
  ready: 'Ready',
  blocked: 'Blocked',
  idle: 'Not planned',
}

/** "n/m done" for a lane caption or an epic tile. */
export function doneText(done: number, total: number): string {
  return `${done}/${total} done`
}
