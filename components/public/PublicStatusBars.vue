<template>
  <div>
    <!-- One listener for the row instead of a tooltip per day: a page can have thousands of bars -->
    <div
      class="flex h-8 items-stretch gap-px sm:gap-0.5"
      role="img"
      :aria-label="summary"
      @pointermove="pick"
      @pointerdown="pick"
      @pointerleave="picked = null"
    >
      <span
        v-for="(day, index) in days"
        :key="day.date"
        :data-index="index"
        :class="[
          'min-w-0 flex-1 rounded-[2px] transition-opacity',
          publicDayClass(day),
          picked !== null && picked !== index ? 'opacity-50' : '',
        ]"
      />
    </div>
    <div class="mt-1.5 flex justify-between gap-2 text-xs text-muted-foreground" aria-hidden="true">
      <template v-if="picked === null">
        <span>{{ days.length }} days ago</span>
        <span>Today</span>
      </template>
      <span v-else class="w-full text-center text-foreground">{{ describe(days[picked]) }}</span>
    </div>
  </div>
</template>

<script>
import { publicDayClass } from '~/lib/public-status'

/** Daily uptime of one component on the public status page. Hover or tap a bar to read its day. */
export default {
  name: 'PublicStatusBars',
  props: {
    // [{ date, uptime }], oldest first
    days: { type: Array, required: true },
  },
  data() {
    return { picked: null }
  },
  computed: {
    /** Screen readers get the bars as one image that names the worst days. */
    summary() {
      const measured = this.days.filter((day) => day.uptime !== null)
      if (!measured.length) return `No checks in the last ${this.days.length} days`
      const bad = measured.filter((day) => day.uptime < 100).sort((a, b) => a.uptime - b.uptime)
      if (!bad.length) return `100% uptime on every checked day of the last ${this.days.length}`
      const worst = bad.slice(0, 5).map((day) => this.describe(day))
      const more = bad.length > worst.length ? `; and ${bad.length - worst.length} more days` : ''
      return `Days below 100% uptime: ${worst.join('; ')}${more}`
    },
  },
  methods: {
    publicDayClass,
    pick(event) {
      const index = event.target?.dataset?.index
      if (index !== undefined) this.picked = Number(index)
    },
    describe(day) {
      const date = new Date(`${day.date}T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
      return `${date}: ${day.uptime === null ? 'no checks' : `${day.uptime}% uptime`}`
    },
  },
}
</script>
