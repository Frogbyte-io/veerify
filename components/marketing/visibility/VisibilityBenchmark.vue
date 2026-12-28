<template>
  <SettingsSection title="You and your competitors" :description="description" data-testid="visibility-benchmark">
    <div v-if="isLoading && !data" class="space-y-2 p-4">
      <Skeleton v-for="n in 4" :key="n" class="h-9 w-full" />
    </div>

    <div v-else-if="error" class="flex items-center gap-2 px-4 py-3 text-sm text-destructive">
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else-if="data" class="transition-opacity" :class="isLoading && 'opacity-60'" :aria-busy="isLoading">
      <!-- The wide table scrolls inside its own focusable box, so the keyboard reaches every column -->
      <div
        class="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=table-container]]:overflow-visible"
        tabindex="0"
        role="region"
        aria-label="You and your competitors"
      >
        <Table>
          <TableCaption class="sr-only">AI visibility of your brand and each competitor</TableCaption>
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
                  <Badge v-if="row.isBrand" variant="info">You</Badge>
                </span>
              </TableHead>
              <TableCell
                v-for="cell in row.cells"
                :key="cell.id"
                class="py-2.5 text-right tabular-nums last:pr-4"
                :data-testid="`visibility-benchmark-${cell.id}`"
              >
                <span class="block font-medium">{{ cell.value }}</span>
                <span v-if="cell.change" class="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Icon
                    v-if="cell.change.direction !== 'same'"
                    :name="cell.change.direction === 'better' ? 'lucide:trending-up' : 'lucide:trending-down'"
                    class="h-3 w-3"
                    :class="cell.change.direction === 'better' ? 'text-success' : 'text-destructive'"
                  />
                  {{ cell.change.text }}
                  <span v-if="cell.change.direction !== 'same'" class="sr-only">({{ cell.change.direction }})</span>
                </span>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <p v-if="rows.length === 1" class="border-t px-4 py-3 text-sm text-muted-foreground">
        Add competitors in
        <NuxtLink to="/marketing/settings" class="text-primary hover:underline">Marketing settings</NuxtLink> to compare
        yourself with them.
      </p>
      <p v-if="unscored" class="border-t px-4 py-3 text-xs text-muted-foreground">
        Sentiment is scored from the next run on. Older answers have no score.
      </p>
    </div>
  </SettingsSection>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { formatMetric, metricChangeLabel, TREND_METRICS } from '~/lib/visibility-trends'

export default {
  name: 'VisibilityBenchmark',

  props: {
    projectId: { type: String, required: true },
    /** Filters as the API takes them (`visibilityApiQuery`) */
    query: { type: Object, required: true },
    /** Changes when the results above were loaded again */
    version: { type: Number, required: true },
  },

  data() {
    return { data: null, isLoading: false, error: null, request: 0, metrics: TREND_METRICS }
  },

  computed: {
    description() {
      const before = this.data?.previousPeriod
      if (!this.data?.period) return 'How often AI assistants name you and your competitors.'
      if (!before) {
        return this.data.ranged
          ? 'There are no runs before this time to compare with.'
          : 'The change appears once there is an earlier run to compare with.'
      }
      if (!this.data.ranged) return `The latest run, with the change since the run of ${this.formatDate(before.to)}.`
      const runs = `${before.runCount} ${before.runCount === 1 ? 'run' : 'runs'}`
      return `The chosen time, with the change since the same length of time before it (${runs}).`
    },
    /** The brand first, then the most visible competitors */
    rows() {
      const visibility = (row) => (row.isBrand ? 2 : (row.current?.visibility ?? -1))
      return [...this.data.rows]
        .sort((a, b) => visibility(b) - visibility(a))
        .map((row) => ({
          ...row,
          cells: TREND_METRICS.map(({ id }) => ({
            id,
            value: formatMetric(id, row.current?.[id]),
            change: metricChangeLabel(id, row.change[id]),
          })),
        }))
    },
    unscored() {
      return (
        this.data.rows.some((row) => row.current?.visibility) &&
        this.data.rows.every((row) => (row.current?.sentiment ?? null) === null)
      )
    },
  },

  watch: {
    version: {
      immediate: true,
      handler() {
        this.load()
      },
    },
    projectId() {
      this.data = null
    },
  },

  methods: {
    formatDate(value) {
      return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    },

    async load() {
      const request = ++this.request
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(`/api/marketing/projects/${this.projectId}/visibility/benchmark`, {
          query: this.query,
        })
        if (request === this.request) this.data = response.data
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Failed to load the comparison')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
  },
}
</script>
