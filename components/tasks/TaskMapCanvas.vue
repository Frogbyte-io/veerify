<template>
  <div class="min-w-0">
    <!--
      Sideways buttons for mice without a horizontal wheel (phones swipe): in a strip above the map, never over its
      nodes.
    -->
    <div
      v-if="more.left || more.right"
      class="flex justify-end gap-1 border-b px-2 py-1 max-sm:hidden"
      data-testid="task-map-scroll-buttons"
    >
      <button
        type="button"
        class="grid h-7 w-7 place-items-center rounded-full border bg-card text-muted-foreground hover:text-foreground disabled:opacity-40"
        aria-label="Scroll the map left"
        :disabled="!more.left"
        @click="scrollBy(-1)"
      >
        <Icon name="lucide:chevron-left" class="h-4 w-4" />
      </button>
      <button
        type="button"
        class="grid h-7 w-7 place-items-center rounded-full border bg-card text-muted-foreground hover:text-foreground disabled:opacity-40"
        aria-label="Scroll the map right"
        data-testid="task-map-scroll-right"
        :disabled="!more.right"
        @click="scrollBy(1)"
      >
        <Icon name="lucide:chevron-right" class="h-4 w-4" />
      </button>
    </div>
    <!-- The map and its edge shades (the shades cover the map only, not the buttons above). -->
    <div class="relative min-w-0">
      <!-- Scrolls both ways (wide maps, many lanes); edge shades and the arrow buttons show there is more. -->
      <div
        ref="scroller"
        class="max-h-[max(360px,calc(100dvh-240px))] overflow-auto overscroll-x-contain [scrollbar-width:thin]"
        data-testid="task-map-scroll"
        @scroll.passive="measure"
      >
        <div ref="canvas" class="relative" :style="{ width: `${layout.width}px`, height: `${layout.height}px` }">
          <div
            v-for="(lane, index) in layout.lanes"
            :key="lane.key"
            class="absolute left-0 border-t"
            :class="index % 2 ? 'bg-muted/40' : ''"
            :style="{ top: `${lane.y}px`, height: `${lane.height}px`, width: `${layout.width}px` }"
            :data-testid="`task-map-lane-${lane.name}`"
            :title="lane.name"
          >
            <!-- The lane's name stays at the left edge while the map scrolls sideways (sticky: no script per frame);
               clicks and drags go through it to the nodes underneath. -->
            <span
              class="pointer-events-none sticky left-0 z-[2] grid w-fit gap-0.5 rounded-br-md px-3 pb-1.5 pt-2.5"
              :class="more.left ? 'bg-card shadow-[1px_1px_0_var(--border)]' : ''"
              :style="{ maxWidth: `${layout.gutter - 8}px` }"
            >
              <!-- The name wraps to two lines (the gutter grows for long names, lib/task-map.ts laneGutter), then
                 truncates; the full name is the tooltip (title on the lane, which takes pointer events). -->
              <span class="flex min-w-0 items-start gap-1.5 text-[12.5px] font-semibold leading-4">
                <span
                  class="mt-1 h-2 w-2 shrink-0 rounded-full"
                  :style="{ backgroundColor: lane.color ? colorVar(lane.color) : 'var(--muted-foreground)' }"
                />
                <span class="line-clamp-2 min-w-0 break-words" data-testid="task-map-lane-name">{{ lane.name }}</span>
              </span>
              <span class="whitespace-nowrap font-mono text-[11px] text-muted-foreground">
                {{ doneText(lane.done, lane.total) }}
              </span>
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
            class="absolute overflow-hidden rounded-[7px] border bg-card text-left text-xs hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="[nodeClass(node), drag && drag.target === node.id ? 'ring-2 ring-primary' : '']"
            :style="{
              left: `${node.x}px`,
              top: `${node.y}px`,
              width: `${layout.node.width}px`,
              height: `${layout.node.height}px`,
            }"
            :data-map-node="node.id"
            :data-testid="`task-map-node-${testKey(node)}`"
            @pointerdown="onPointerDown(node, $event)"
            @click="onClick(node)"
          >
            <!-- A block of its own: a button centres its content, which must start at the top. -->
            <span class="flex h-full min-w-0 flex-col gap-[3px] px-2 py-1.5">
              <slot name="node" :node="node" :title-lines="layout.node.titleLines" />
            </span>
          </button>
        </div>
      </div>
      <div
        v-if="more.right"
        class="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-card to-transparent"
        aria-hidden="true"
        data-testid="task-map-more-right"
      />
      <div
        v-if="more.down"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card to-transparent"
        aria-hidden="true"
        data-testid="task-map-more-down"
      />
    </div>
  </div>
</template>

<script>
import { areaColorVar } from '~/lib/task-areas'
import { doneText, edgePath } from '~/lib/task-map'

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
      // Whether there is more to scroll to: the edge shades, the buttons and the lane names' background.
      more: { left: false, right: false, down: false },
      resizeObserver: null,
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
          d: edgePath(from, to, this.layout.node),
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
  watch: {
    layout() {
      this.$nextTick(this.measure)
    },
  },
  mounted() {
    this.measure()
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.measure())
      this.resizeObserver.observe(this.$refs.scroller)
    }
  },
  beforeUnmount() {
    this.stopDrag()
    this.resizeObserver?.disconnect()
  },
  methods: {
    colorVar: areaColorVar,
    measure() {
      const el = this.$refs.scroller
      if (!el) return
      const more = {
        left: el.scrollLeft > 1,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
        down: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
      }
      // Only on a change: scrolling must not re-render every node and arrow per frame.
      if (more.left !== this.more.left || more.right !== this.more.right || more.down !== this.more.down) {
        this.more = more
      }
    },
    scrollBy(direction) {
      const el = this.$refs.scroller
      if (el) el.scrollBy({ left: direction * Math.max(160, el.clientWidth * 0.7), behavior: 'smooth' })
    },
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
        x1: node.x + this.layout.node.width,
        y1: node.y + this.layout.node.height / 2,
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
      this.autoScroll(event)
      this.drag.x2 = at.x
      this.drag.y2 = at.y
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-map-node]')
      const id = hit && this.$refs.canvas.contains(hit) ? hit.getAttribute('data-map-node') : null
      this.drag.target = id && id !== this.drag.source ? id : null
    },
    /** While linking, holding the pointer near an edge of the box scrolls it, so a node out of view can be reached. */
    autoScroll(event) {
      const el = this.$refs.scroller
      if (!el) return
      const box = el.getBoundingClientRect()
      const step = (low, high, at) => (at < low + 32 ? -16 : at > high - 32 ? 16 : 0)
      const left = step(box.left, box.right, event.clientX)
      const top = step(box.top, box.bottom, event.clientY)
      if (left || top) el.scrollBy({ left, top })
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
