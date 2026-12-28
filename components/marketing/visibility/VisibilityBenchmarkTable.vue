<template>
  <!-- The wide table scrolls inside its own focusable box, so the keyboard reaches every column -->
  <div
    class="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=table-container]]:overflow-visible"
    tabindex="0"
    role="region"
    :aria-label="label"
  >
    <Table>
      <TableCaption class="sr-only">AI visibility of each product</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col" class="pl-4">Product</TableHead>
          <TableHead v-for="metric in metrics" :key="metric.id" scope="col" class="text-right last:pr-4">
            <span :title="metric.description">{{ metric.label }}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in rows" :key="row.key" data-testid="visibility-benchmark-row">
          <TableHead scope="row" class="max-w-56 pl-4 text-foreground">
            <span class="flex items-center gap-2">
              <span class="truncate" :class="!row.isBrand && 'font-normal'">{{ row.label }}</span>
              <Badge v-if="row.isBrand && brandBadge" variant="info">{{ brandBadge }}</Badge>
            </span>
          </TableHead>
          <TableCell
            v-for="cell in row.cells"
            :key="cell.id"
            class="py-2.5 text-right tabular-nums last:pr-4"
            :data-testid="`visibility-benchmark-${cell.id}`"
          >
            <span class="block font-medium">{{ cell.value }}</span>
            <MarketingMetricChange v-if="cell.change" :change="cell.change" />
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
</template>

<script>
import { TREND_METRICS } from '~/lib/visibility-trends'

export default {
  name: 'VisibilityBenchmarkTable',

  props: {
    /** [{ key, label, isBrand, cells: [{ id, value, change }] }], cells in the order of `TREND_METRICS` */
    rows: { type: Array, required: true },
    label: { type: String, required: true },
    /** Marks the brand's row */
    brandBadge: { type: String, default: '' },
  },

  data() {
    return { metrics: TREND_METRICS }
  },
}
</script>
