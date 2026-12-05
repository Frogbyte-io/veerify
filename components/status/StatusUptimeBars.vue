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
    summary() {
      const bad = this.days.filter((d) => d.failures > 0).length
      return bad
        ? `${bad} of the last ${this.days.length} days had failed checks`
        : `No failed checks in the last ${this.days.length} days`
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
