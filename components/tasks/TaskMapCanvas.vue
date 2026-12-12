<template>
  <div class="overflow-x-auto overscroll-x-contain" data-testid="task-map-scroll">
    <div ref="canvas" class="relative" :style="{ width: `${layout.width}px`, height: `${layout.height}px` }">
      <div
        v-for="(lane, index) in layout.lanes"
        :key="lane.key"
        class="absolute left-0 border-t"
        :class="index % 2 ? 'bg-muted/40' : ''"
        :style="{ top: `${lane.y}px`, height: `${lane.height}px`, width: `${layout.width}px` }"
        :data-testid="`task-map-lane-${lane.name}`"
      >
        <span class="absolute left-3 top-2.5 flex max-w-[130px] items-center gap-1.5 text-[12.5px] font-semibold">
          <span
            class="h-2 w-2 shrink-0 rounded-full"
            :style="{ backgroundColor: lane.color ? colorVar(lane.color) : 'var(--muted-foreground)' }"
          />
          <span class="truncate">{{ lane.name }}</span>
        </span>
        <span class="absolute left-3 top-[30px] font-mono text-[11px] text-muted-foreground">
          {{ doneText(lane.done, lane.total) }}
        </span>
      </div>

      <svg
        class="pointer-events-none absolute inset-0 overflow-visible"
        :width="layout.width"
        :height="layout.height"
        aria-hidden="true"
      >
        <defs>
          <marker
            :id="`${uid}-arrow`"
            viewBox="0 0 8 8"
            refX="2"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
          </marker>
          <marker
            :id="`${uid}-arrow-primary`"
            viewBox="0 0 8 8"
            refX="2"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 z" fill="var(--primary)" />
          </marker>
        </defs>
        <path
          v-for="edge in drawnEdges"
          :key="edge.key"
          :d="edge.d"
          fill="none"
          :stroke="edge.stroke"
          :stroke-width="edge.width"
          :stroke-dasharray="edge.dash"
          :marker-end="`url(#${uid}-${edge.proposed ? 'arrow-primary' : 'arrow'})`"
          :data-testid="`task-map-edge-${edge.kind}`"
          :data-edge="`${edge.from}>${edge.to}`"
        />
        <line
          v-if="drag && drag.moved"
          :x1="drag.x1"
          :y1="drag.y1"
          :x2="drag.x2"
          :y2="drag.y2"
          stroke="var(--primary)"
          stroke-width="2"
          stroke-dasharray="5 4"
          :marker-end="`url(#${uid}-arrow-primary)`"
          data-testid="task-map-drag-line"
        />
      </svg>

      <button
        v-for="node in layout.nodes"
        :key="node.id"
        type="button"
        class="absolute grid content-start gap-[3px] overflow-hidden rounded-[7px] border bg-card px-2 py-1.5 text-left text-xs hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="[nodeClass(node), drag && drag.target === node.id ? 'ring-2 ring-primary' : '']"
        :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${nodeWidth}px`, height: `${nodeHeight}px` }"
        :data-map-node="node.id"
        :data-testid="`task-map-node-${testKey(node)}`"
        @pointerdown="onPointerDown(node, $event)"
        @click="onClick(node)"
      >
        <slot name="node" :node="node" />
      </button>
    </div>
  </div>
</template>

<script>
import { areaColorVar } from '~/lib/task-areas'
import { doneText, edgePath, MAP_NODE_HEIGHT, MAP_NODE_WIDTH } from '~/lib/task-map'

let nextUid = 0

/**
 * Draws a laid-out map (Stage 12G, `lib/task-map.ts`): area lanes, arrows (SVG) and nodes (buttons; their content is
 * the `node` slot). `edges` are `{ from, to, kind }` with kind `suggested` (dashed), `open` (the need is not done:
 * darker) or `done`; `proposedEdges` (Stage 12I: Plan with AI) are drawn dashed in the primary colour. With `linkable`,
 * dragging one node onto another with a mouse or pen emits `link` `{ from, to }` (`to` then needs `from`); touch
 * scrolls instead. A click emits `open`.
 */
export default {
  name: 'TaskMapCanvas',
  props: {
    layout: { type: Object, required: true },
    edges: { type: Array, default: () => [] },
    proposedEdges: { type: Array, default: () => [] },
    linkable: { type: Boolean, default: false },
    /** `(node) => string` extra classes of a node. */
    nodeClassOf: { type: Function, default: null },
  },
  emits: ['open', 'link'],
  data() {
    return {
      uid: `task-map-${++nextUid}`,
      nodeWidth: MAP_NODE_WIDTH,
      nodeHeight: MAP_NODE_HEIGHT,
      drag: null,
      // A drag ends with a click on the node it started on; that click must not open it.
      suppressClick: false,
    }
  },
  computed: {
    positions() {
      return new Map(this.layout.nodes.map((node) => [node.id, node]))
    },
    drawnEdges() {
      const drawn = []
      const add = (edge, proposed) => {
        const from = this.positions.get(edge.from)
        const to = this.positions.get(edge.to)
        if (!from || !to) return
        const kind = proposed ? 'proposed' : edge.kind || 'done'
        drawn.push({
          key: `${proposed ? 'p' : 'e'}:${edge.from}>${edge.to}`,
          from: edge.from,
          to: edge.to,
          kind,
          proposed,
          d: edgePath(from, to),
          stroke: proposed ? 'var(--primary)' : kind === 'open' ? 'var(--muted-foreground)' : 'var(--input)',
          width: proposed ? 2 : 1.5,
          dash: proposed ? '5 4' : kind === 'suggested' ? '4 4' : undefined,
        })
      }
      for (const edge of this.edges) add(edge, false)
      for (const edge of this.proposedEdges) add(edge, true)
      return drawn
    },
  },
  beforeUnmount() {
    this.stopDrag()
  },
  methods: {
    colorVar: areaColorVar,
    doneText,
    nodeClass(node) {
      return this.nodeClassOf ? this.nodeClassOf(node) : ''
    },
    testKey(node) {
      return node.item?.key || node.item?.epic?.key || node.id
    },
    onClick(node) {
      if (this.suppressClick) {
        this.suppressClick = false
        return
      }
      this.$emit('open', node)
    },
    point(event) {
      const rect = this.$refs.canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    },
    onPointerDown(node, event) {
      // Phones and tablets scroll the map with a finger; linking is "Needs…" in the task panel there.
      if (!this.linkable || event.pointerType === 'touch' || event.button !== 0) return
      const start = this.point(event)
      this.drag = {
        source: node.id,
        target: null,
        moved: false,
        startX: start.x,
        startY: start.y,
        x1: node.x + MAP_NODE_WIDTH,
        y1: node.y + MAP_NODE_HEIGHT / 2,
        x2: start.x,
        y2: start.y,
      }
      window.addEventListener('pointermove', this.onPointerMove)
      window.addEventListener('pointerup', this.onPointerUp)
      window.addEventListener('keydown', this.onDragKey)
    },
    onPointerMove(event) {
      if (!this.drag) return
      const at = this.point(event)
      if (!this.drag.moved && Math.hypot(at.x - this.drag.startX, at.y - this.drag.startY) < 6) return
      this.drag.moved = true
      this.drag.x2 = at.x
      this.drag.y2 = at.y
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-map-node]')
      const id = hit && this.$refs.canvas.contains(hit) ? hit.getAttribute('data-map-node') : null
      this.drag.target = id && id !== this.drag.source ? id : null
    },
    onPointerUp() {
      const drag = this.drag
      this.stopDrag()
      if (!drag?.moved) return
      this.suppressClick = true
      // The click that follows a drag lands (or not) right away; never block a later real click.
      setTimeout(() => (this.suppressClick = false), 0)
      if (drag.target) this.$emit('link', { from: drag.source, to: drag.target })
    },
    onDragKey(event) {
      if (event.key === 'Escape') this.stopDrag()
    },
    stopDrag() {
      this.drag = null
      if (!import.meta.client) return
      window.removeEventListener('pointermove', this.onPointerMove)
      window.removeEventListener('pointerup', this.onPointerUp)
      window.removeEventListener('keydown', this.onDragKey)
    },
  },
}
</script>
