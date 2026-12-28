<template>
  <span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
    <Icon
      v-if="change.direction !== 'same'"
      :name="change.direction === 'better' ? 'lucide:trending-up' : 'lucide:trending-down'"
      class="h-3 w-3"
      :class="change.direction === 'better' ? 'text-success' : 'text-destructive'"
    />
    {{ change.text }}
    <span v-if="change.direction !== 'same'" class="sr-only">({{ change.direction }})</span>
  </span>
</template>

<script>
/** A change of a figure, `MetricChange` in lib/visibility-trends.ts. */
export default {
  name: 'MarketingMetricChange',

  props: {
    change: { type: Object, required: true },
  },
}
</script>
