<template>
  <div class="flex h-6 min-w-0 items-stretch gap-px" role="img" :aria-label="summary">
    <TooltipProvider :delay-duration="100">
      <Tooltip v-for="day in days" :key="day.date">
        <TooltipTrigger as-child>
          <span :class="['min-w-[2px] flex-1 rounded-[2px]', dayBarClass(day)]" />
        </TooltipTrigger>
        <TooltipContent>
          <p class="text-xs font-medium">{{ formatDay(day.date) }}</p>
          <p class="text-xs">{{ describe(day) }}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  </div>
</template>

<script>
import { dayBarClass } from '~/lib/status-monitors'

export default {
  name: 'StatusUptimeBars',
  props: {
    days: { type: Array, required: true },
  },
  computed: {
    /** Screen readers get the bars as one image: the label names the days with failures (worst first). */
    summary() {
      const bad = this.days.filter((d) => d.failures > 0)
      if (this.days.every((d) => !d.checks)) return `No checks recorded in the last ${this.days.length} days`
      if (!bad.length) return `No failed checks in the last ${this.days.length} days`
      const worst = [...bad]
        .sort((a, b) => b.failures / b.checks - a.failures / a.checks)
        .slice(0, 5)
        .map((d) => `${this.formatDay(d.date)}: ${this.describe(d)}`)
      const more = bad.length > worst.length ? `, and ${bad.length - worst.length} more` : ''
      return `${bad.length} of the last ${this.days.length} days had failed checks. ${worst.join('; ')}${more}`
    },
  },
  methods: {
    dayBarClass,
    formatDay(date) {
      return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
    },
    describe(day) {
      if (!day.checks) return 'No checks'
      if (!day.failures) return `${day.checks} checks, all passed`
      const pct = (((day.checks - day.failures) / day.checks) * 100).toFixed(1)
      return `${day.failures} of ${day.checks} checks failed (${pct}% up)`
    },
  },
}
</script>
