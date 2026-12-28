<template>
  <div data-testid="visibility-trend-chart">
    <div class="flex gap-2">
      <div
        class="flex h-56 w-9 shrink-0 flex-col justify-between text-right text-xs leading-none tabular-nums text-muted-foreground"
        aria-hidden="true"
      >
        <span v-for="tick in ticks" :key="tick">{{ format(tick) }}</span>
      </div>
      <div
        ref="plot"
        class="relative h-56 min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        tabindex="0"
        role="group"
        :aria-label="`${label} per week. Use the left and right arrow keys to read each week.`"
        @pointermove="onPointer"
        @pointerdown="onPointer"
        @pointerleave="active = null"
        @focus="active = active ?? weeks.length - 1"
        @blur="active = null"
        @keydown="onKey"
      >
        <svg
          class="absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line
            v-for="height in [0, 50, 100]"
            :key="height"
            x1="0"
            x2="100"
            :y1="height"
            :y2="height"
            class="stroke-border"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <line
            v-if="active !== null"
            :x1="x(active)"
            :x2="x(active)"
            y1="0"
            y2="100"
            class="stroke-muted-foreground"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <!-- The first series is drawn last, on top -->
          <g v-for="line in drawn" :key="line.key" :stroke="line.color" fill="none" stroke-linecap="round">
            <polyline
              v-for="(points, index) in line.segments"
              :key="index"
              :points="points"
              stroke-width="2"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
            <!-- Zero-length round-capped lines stay round under preserveAspectRatio="none" -->
            <line
              v-for="dot in line.dots"
              :key="dot.index"
              :x1="dot.x"
              :x2="dot.x"
              :y1="dot.y"
              :y2="dot.y"
              stroke-width="8"
              vector-effect="non-scaling-stroke"
              data-testid="visibility-trend-dot"
            />
          </g>
        </svg>
        <div
          v-if="active !== null"
          role="status"
          class="pointer-events-none absolute top-1 z-10 min-w-40 max-w-60 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
          :style="tooltipStyle"
          data-testid="visibility-trend-tooltip"
        >
          <p class="mb-1 text-muted-foreground">Week of {{ weekLabel(weeks[active], true) }}</p>
          <p v-if="lines.every((line) => line.values[active] === null)">No data</p>
          <template v-else>
            <p v-for="line in lines" :key="line.key" class="flex items-center gap-2">
              <span class="h-0.5 w-3 shrink-0 rounded-full" :style="{ background: line.color }" />
              <span class="font-medium tabular-nums">{{ format(line.values[active]) }}</span>
              <span class="truncate text-muted-foreground">{{ line.label }}</span>
            </p>
          </template>
        </div>
      </div>
    </div>
    <div class="mt-2 flex justify-between pl-11 text-xs text-muted-foreground" aria-hidden="true">
      <span v-for="index in labelled" :key="index">{{ weekLabel(weeks[index]) }}</span>
    </div>
  </div>
</template>

<script>
import { formatMetric, lineSegments, trendScale, weekLabel } from '~/lib/visibility-trends'

export default {
  name: 'VisibilityTrendChart',

  props: {
    metric: { type: String, required: true },
    label: { type: String, required: true },
    /** Mondays as `YYYY-MM-DD`, at least two */
    weeks: { type: Array, required: true },
    /** [{ key, label, color, values }]: one value per week, null where nothing was measured */
    lines: { type: Array, required: true },
  },

  data() {
    return { active: null }
  },

  computed: {
    scale() {
      return trendScale(
        this.metric,
        this.lines.flatMap((line) => line.values)
      )
    },
    ticks() {
      const { top, bottom } = this.scale
      return [top, (top + bottom) / 2, bottom]
    },
    drawn() {
      return [...this.lines].reverse().map((line) => {
        const segments = lineSegments(line.values)
        const point = (item) => ({ index: item.index, x: this.x(item.index), y: this.y(item.value) })
        // A lone week has no line, and the week that is read gets a mark
        const dots = segments.flatMap((items, order) =>
          items.filter(
            (item) =>
              items.length === 1 ||
              item.index === this.active ||
              (order === segments.length - 1 && item === items[items.length - 1])
          )
        )
        return {
          key: line.key,
          color: line.color,
          segments: segments
            .filter((items) => items.length > 1)
            .map((items) =>
              items
                .map(point)
                .map((item) => `${item.x},${item.y}`)
                .join(' ')
            ),
          dots: dots.map(point),
        }
      })
    },
    tooltipStyle() {
      const left = this.x(this.active)
      return left > 50 ? { right: `calc(${100 - left}% + 8px)` } : { left: `calc(${left}% + 8px)` }
    },
    /** The weeks written under the chart: the first, the middle when there is one, and the last. */
    labelled() {
      const last = this.weeks.length - 1
      return last >= 4 && last % 2 === 0 ? [0, last / 2, last] : [0, last]
    },
  },

  watch: {
    weeks() {
      this.active = null
    },
  },

  methods: {
    weekLabel,
    format(value) {
      return formatMetric(this.metric, value)
    },
    x(index) {
      return (index / Math.max(1, this.weeks.length - 1)) * 100
    },
    y(value) {
      const { top, bottom } = this.scale
      return ((top - value) / (top - bottom)) * 100
    },
    onPointer(event) {
      const { left, width } = this.$refs.plot.getBoundingClientRect()
      const share = width ? (event.clientX - left) / width : 0
      this.active = Math.round(Math.min(1, Math.max(0, share)) * (this.weeks.length - 1))
    },
    onKey(event) {
      const last = this.weeks.length - 1
      const from = this.active ?? last
      const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key]
      if (to === undefined) return
      event.preventDefault()
      this.active = Math.min(last, Math.max(0, to))
    },
  },
}
</script>
