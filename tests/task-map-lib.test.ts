import { describe, expect, it } from 'vitest'

import {
  laneGutter,
  MAP_COMPACT_GUTTER,
  MAP_GUTTER_GROWTH,
  edgePath,
  layoutEpicMap,
  layoutProjectMap,
  MAP_COLUMN_GAP,
  MAP_NODE_MAX_WIDTH,
  MAP_NODE_MIN_WIDTH,
  mapNodeSize,
  MAP_GUTTER,
  mapNodeState,
  orderDepths,
  type EpicMapNode,
  type ProjectMapEpic,
} from '~/lib/task-map'
import { groupTasksByArea, groupTasksForView } from '~/lib/task-page'

const hw = { id: 'hw', name: 'Hardware', color: 'orange' }
const fw = { id: 'fw', name: 'Firmware', color: 'teal' }

describe('orderDepths', () => {
  it('uses the longest path and ignores edges that close a cycle or point at unknown ids', () => {
    const depth = orderDepths(
      ['a', 'b', 'c', 'd'],
      [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'a', to: 'c' },
        { from: 'x', to: 'd' },
      ]
    )
    expect(Object.fromEntries(depth)).toEqual({ a: 0, b: 1, c: 2, d: 0 })
    const looped = orderDepths(
      ['a', 'b', 'c'],
      [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'c', to: 'a' },
      ]
    )
    expect([...looped.values()].sort()).toEqual([0, 1, 2])
  })
})

const epic = (id: string, number: number, area: typeof hw | null, extra: Partial<ProjectMapEpic> = {}) => ({
  id,
  key: `ACME-E${number}`,
  number,
  title: id,
  parentEpicId: null,
  area,
  counts: { done: 1 },
  total: 3,
  ...extra,
})

describe('layoutProjectMap', () => {
  it('puts epics in area lanes by area order, No area last, columns by suggested order', () => {
    const layout = layoutProjectMap({
      areas: [hw, fw],
      epics: [epic('firmware', 2, fw), epic('board', 1, hw), epic('misc', 3, null)],
      edges: [{ from: 'board', to: 'firmware' }],
      loose: [{ areaId: 'hw', open: 2 }],
    })
    expect(layout.lanes.map((lane) => lane.name)).toEqual(['Hardware', 'Firmware', 'No area'])
    const node = (id: string) => layout.nodes.find((n) => n.id === id)!
    expect(node('board').column).toBe(0)
    expect(node('firmware').column).toBe(1)
    expect(node('firmware').x).toBe(MAP_GUTTER + layout.node.width + MAP_COLUMN_GAP)
    // The loose tile follows the lane's last epic.
    expect(node('loose:hw').column).toBe(1)
    expect(layout.lanes[0]).toMatchObject({ done: 1, total: 5 })
    expect(node('board').y).toBeLessThan(node('firmware').y)
  })

  it('stacks epics of the same column and keeps children right after their parent', () => {
    const layout = layoutProjectMap({
      areas: [hw],
      epics: [epic('p', 1, hw), epic('other', 2, hw), epic('child', 3, hw, { parentEpicId: 'p' })],
      edges: [],
      loose: [],
    })
    const order = [...layout.nodes].sort((a, b) => a.y - b.y).map((n) => n.id)
    expect(order).toEqual(['p', 'child', 'other'])
    expect(layout.lanes[0]!.height).toBeGreaterThan(0)
    const child = layout.nodes.find((n) => n.id === 'child')!.item
    expect(child.kind === 'epic' && child.parentTitle).toBe('p')
  })
})

const node = (id: string, area: typeof hw | null, extra: Partial<EpicMapNode> = {}): EpicMapNode => ({
  id,
  key: `ACME-${id.length}${id.charCodeAt(0)}`,
  title: id,
  status: 'todo',
  readiness: 'ready',
  epicId: 'e',
  area,
  ...extra,
})

describe('layoutEpicMap', () => {
  it('lays connected tasks by depth in lanes, sends unlinked ones to the tray, keeps external nodes', () => {
    const layout = layoutEpicMap({
      areas: [hw, fw],
      tasks: [node('a', hw), node('b', fw), node('loose', hw)],
      external: [node('x', null, { epicId: null })],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'x', to: 'a' },
        { from: 'gone', to: 'a' },
      ],
    })
    expect(layout.tray.map((t) => t.id)).toEqual(['loose'])
    const placed = Object.fromEntries(layout.nodes.map((n) => [n.id, n]))
    expect(placed.x!.column).toBe(0)
    expect(placed.a!.column).toBe(1)
    expect(placed.b!.column).toBe(2)
    expect(placed.x!.item.external).toBe(true)
    expect(layout.edges).toHaveLength(2)
    expect(layout.lanes.map((l) => l.name)).toEqual(['Hardware', 'Firmware', 'No area'])
  })

  it('draws an empty map when nothing is linked', () => {
    const layout = layoutEpicMap({ areas: [], tasks: [node('a', null)], external: [], edges: [] })
    expect(layout.nodes).toEqual([])
    expect(layout.tray).toHaveLength(1)
  })
})

describe('drawing helpers', () => {
  it('draws a curve from the right edge to the left edge', () => {
    expect(edgePath({ x: 0, y: 0 }, { x: 300, y: 0 }, { width: 178, height: 58 })).toMatch(/^M178,29 C/)
  })

  it('sizes nodes to their titles within bounds: two lines when needed, room for the bar', () => {
    const short = mapNodeSize(['Board', 'Firmware'])
    expect(short).toMatchObject({ width: MAP_NODE_MIN_WIDTH, titleLines: 1 })
    const long = mapNodeSize(['A rather long task title that needs two lines on its node'])
    expect(long.titleLines).toBe(2)
    expect(long.width).toBeGreaterThan(MAP_NODE_MIN_WIDTH)
    expect(long.width).toBeLessThanOrEqual(MAP_NODE_MAX_WIDTH)
    expect(long.height).toBeGreaterThan(short.height)
    expect(mapNodeSize(['x'.repeat(500)]).width).toBe(MAP_NODE_MAX_WIDTH)
    expect(mapNodeSize(['Board'], { bar: true }).height).toBeGreaterThan(short.height)
    // Wide glyphs count as wide: 14 of them need two lines.
    expect(mapNodeSize(['新製品の基板設計とテスト計画']).titleLines).toBe(2)
  })

  it('lays nodes out with the size of the longest title', () => {
    const layout = layoutProjectMap({
      areas: [hw],
      epics: [epic('a', 1, hw, { title: 'A rather long epic title that needs two lines' }), epic('b', 2, hw)],
      edges: [{ from: 'a', to: 'b' }],
      loose: [],
    })
    const b = layout.nodes.find((n) => n.id === 'b')!
    expect(b.x).toBe(MAP_GUTTER + layout.node.width + MAP_COLUMN_GAP)
    expect(layout.node.titleLines).toBe(2)
    expect(layout.width).toBeGreaterThanOrEqual(b.x + layout.node.width)
  })

  it('maps status and readiness to a node state', () => {
    expect(mapNodeState('done', null)).toBe('done')
    expect(mapNodeState('review', null)).toBe('progress')
    expect(mapNodeState('waiting', null)).toBe('waiting')
    expect(mapNodeState('todo', 'blocked')).toBe('blocked')
    expect(mapNodeState('todo', 'ready')).toBe('ready')
    expect(mapNodeState('backlog', null)).toBe('idle')
  })
})

describe('group by area', () => {
  const t = (id: string, area: { id: string; name: string } | null) => ({ id, area })
  it('groups by name across projects in area order, No area last', () => {
    const groups = groupTasksByArea(
      [t('1', { id: 'p1-sw', name: 'Software' }), t('2', null), t('3', { id: 'p2-sw', name: 'software' }), t('4', hw)],
      ['Hardware', 'Software']
    )
    expect(groups.map((g) => [g.label, g.tasks.map((x) => x.id)])).toEqual([
      ['Hardware', ['4']],
      ['Software', ['1', '3']],
      ['No area', ['2']],
    ])
  })

  it('is a grouping of the list', () => {
    const tasks = [{ id: '1', projectId: 'p', status: 'todo', number: 1, area: hw }]
    expect(groupTasksForView(tasks, 'area', [], '2026-12-12')[0]!.label).toBe('Hardware')
  })
})

describe('laneGutter (#287)', () => {
  it('keeps the base for short names and grows, within a limit, for long ones', () => {
    expect(laneGutter(['Ops', 'Mech'], MAP_COMPACT_GUTTER)).toBe(MAP_COMPACT_GUTTER)
    // Hardware no longer truncates on a narrow map: the gutter grows a little for it.
    expect(laneGutter(['Hardware'], MAP_COMPACT_GUTTER)).toBeGreaterThan(MAP_COMPACT_GUTTER)
    const long = laneGutter(['Production and final assembly'], MAP_COMPACT_GUTTER)
    expect(long).toBeGreaterThan(MAP_COMPACT_GUTTER)
    expect(long).toBeLessThanOrEqual(MAP_COMPACT_GUTTER + MAP_GUTTER_GROWTH)
    expect(laneGutter(['x'.repeat(200)], MAP_GUTTER)).toBe(MAP_GUTTER + MAP_GUTTER_GROWTH)
  })
})
