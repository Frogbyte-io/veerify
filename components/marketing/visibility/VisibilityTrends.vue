<template>
  <SettingsSection
    title="Over time"
    :description="`${metricInfo.description} One figure per week with a finished run.`"
    padded
    data-testid="visibility-trends"
  >
    <div class="space-y-4">
      <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Chart settings">
        <Tabs v-model="metric" class="max-w-full">
          <TabsList class="max-w-full overflow-x-auto" aria-label="Figure">
            <TabsTrigger
              v-for="item in metrics"
              :key="item.id"
              :value="item.id"
              :data-testid="`visibility-trend-${item.id}`"
            >
              {{ item.label }}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Select v-if="!preset" v-model="split">
          <SelectTrigger aria-label="One line per" data-testid="visibility-trend-split"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="competitor">By competitor</SelectItem>
            <SelectItem value="provider">By engine</SelectItem>
            <SelectItem value="tag">By tag</SelectItem>
          </SelectContent>
        </Select>
        <Select v-if="split !== 'competitor' && subjects.length > 1" v-model="subject">
          <SelectTrigger class="max-w-48" aria-label="Product" data-testid="visibility-trend-subject">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="item in subjects" :key="item.key" :value="item.key">{{ item.label }}</SelectItem>
          </SelectContent>
        </Select>
        <Button
          v-if="hasChart"
          variant="outline"
          class="sm:ml-auto"
          data-testid="visibility-trend-view"
          @click="asTable = !asTable"
        >
          {{ asTable ? 'Show chart' : 'Show table' }}
        </Button>
      </div>

      <Skeleton v-if="isLoading && !data" class="h-64 w-full" />

      <div v-else-if="error" class="flex items-center gap-2 text-sm text-destructive">
        <span>{{ error }}</span>
        <Button variant="outline" size="sm" @click="load">Retry</Button>
      </div>

      <div
        v-else-if="data"
        class="space-y-4 transition-opacity"
        :class="isLoading && 'opacity-60'"
        :aria-busy="isLoading"
      >
        <p v-if="!hasChart" class="text-sm text-muted-foreground" data-testid="visibility-trend-empty">
          {{ emptyText }}
        </p>
        <template v-else>
          <template v-if="!asTable">
            <VisibilityTrendChart :metric="metric" :label="metricInfo.label" :weeks="data.weeks" :lines="lines" />
            <div class="flex flex-wrap gap-1.5" role="group" aria-label="Lines in the chart">
              <Button
                v-for="item in series"
                :key="item.key"
                variant="ghost"
                size="sm"
                class="max-w-full gap-2"
                :class="!isShown(item.key) && 'text-muted-foreground'"
                :aria-pressed="isShown(item.key)"
                :disabled="!isShown(item.key) && lines.length >= maxLines"
                :title="
                  !isShown(item.key) && lines.length >= maxLines ? `Hide a line first: at most ${maxLines}` : null
                "
                data-testid="visibility-trend-line"
                @click="toggle(item.key)"
              >
                <span
                  class="h-0.5 w-4 shrink-0 rounded-full"
                  :class="!isShown(item.key) && 'bg-border'"
                  :style="isShown(item.key) ? { background: color(item.key) } : null"
                />
                <span class="truncate">{{ item.label }}</span>
              </Button>
            </div>
          </template>
          <!-- In chart view the same table is there for screen readers -->
          <div
            class="outline-none focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=table-container]]:overflow-visible"
            :class="asTable ? 'overflow-x-auto' : 'sr-only'"
            :tabindex="asTable ? 0 : null"
            role="region"
            :aria-label="`${metricInfo.label} per week`"
            data-testid="visibility-trend-table"
          >
            <Table>
              <TableCaption class="sr-only">{{ metricInfo.label }} per week</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Week of</TableHead>
                  <TableHead v-for="item in series" :key="item.key" scope="col" class="text-right">
                    {{ item.label }}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="row in tableRows" :key="row.week">
                  <TableHead scope="row" class="font-normal">{{ weekLabel(row.week, true) }}</TableHead>
                  <TableCell v-for="(value, index) in row.values" :key="index" class="text-right tabular-nums">
                    <span v-if="value === null"
                      ><span aria-hidden="true">–</span><span class="sr-only">No data</span></span
                    >
                    <template v-else>{{ format(value) }}</template>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </template>
        <p v-if="data.truncated" class="text-xs text-muted-foreground">
          Only the newest {{ data.runCount }} runs of this time are shown.
        </p>
      </div>
    </div>
  </SettingsSection>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { engineLabel } from '~/lib/visibility-filters'
import {
  assignColors,
  defaultLines,
  formatMetric,
  MAX_TREND_LINES,
  TREND_METRICS,
  weekLabel,
} from '~/lib/visibility-trends'

export default {
  name: 'VisibilityTrends',

  props: {
    projectId: { type: String, default: '' },
    /** Filters as the API takes them (`visibilityApiQuery`) */
    query: { type: Object, default: () => ({}) },
    /** Changes when the results above were loaded again */
    version: { type: Number, default: 0 },
    /** The trend by competitor when it is there already (a shared report); nothing is loaded then */
    preset: { type: Object, default: null },
  },

  data() {
    return {
      data: null,
      isLoading: false,
      error: null,
      request: 0,
      metric: 'visibility',
      split: 'competitor',
      subject: 'brand',
      asTable: false,
      metrics: TREND_METRICS,
      maxLines: MAX_TREND_LINES,
      /** Chart colour per shown line */
      colors: {},
      /** Someone chose the lines, so new results keep that choice */
      chosen: false,
    }
  },

  computed: {
    metricInfo() {
      return TREND_METRICS.find((item) => item.id === this.metric)
    },
    subjects() {
      return this.data?.subjects ?? []
    },
    series() {
      return this.data.series.map((item) => ({
        key: item.key,
        label: this.data.split === 'provider' ? engineLabel(item.label) : item.label,
        values: item.points.map((point) => point?.[this.metric] ?? null),
      }))
    },
    lines() {
      return this.series
        .filter((item) => this.isShown(item.key))
        .map((item) => ({ ...item, color: this.color(item.key) }))
    },
    measured() {
      return Boolean(
        this.data?.series.some((item) => item.points.some((point) => (point?.[this.metric] ?? null) !== null))
      )
    },
    hasChart() {
      return this.measured && this.data.weeks.length > 1
    },
    emptyText() {
      const { runCount, split, series, weeks } = this.data
      if (!runCount) return 'No run finished in this time.'
      if (split === 'tag' && !series.length) return 'None of these prompts have a tag. Add tags to your prompts above.'
      if (!series.some((item) => item.total)) return 'No answers match these filters.'
      if (this.metric === 'sentiment' && !this.measured) {
        return 'No sentiment scores yet. They start with the next run that names your brand.'
      }
      if (!this.measured) return 'Nothing was measured in this time.'
      return weeks.length > 1 ? '' : 'The chart appears once runs have finished in two different weeks.'
    },
    /** Newest week first */
    tableRows() {
      return this.data.weeks
        .map((week, index) => ({ week, values: this.series.map((item) => item.values[index]) }))
        .reverse()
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
      this.subject = 'brand'
      this.colors = {}
      this.chosen = false
    },
    split() {
      this.load()
    },
    subject() {
      if (this.split !== 'competitor') this.load()
    },
  },

  methods: {
    weekLabel,
    format(value) {
      return formatMetric(this.metric, value)
    },
    isShown(key) {
      return Object.hasOwn(this.colors, key)
    },
    color(key) {
      return `var(--chart-${this.colors[key] + 1})`
    },
    toggle(key) {
      this.chosen = true
      const shown = Object.keys(this.colors)
      this.colors = assignColors(
        this.isShown(key) ? shown.filter((item) => item !== key) : [...shown, key],
        this.colors
      )
    },

    show(data) {
      // Other lines: start again. The same kind of lines keep their colours.
      if (data.split !== this.data?.split) {
        this.colors = {}
        this.chosen = false
      }
      const keys = data.series.map((item) => item.key)
      const kept = this.chosen ? keys.filter((key) => this.isShown(key)) : []
      this.colors = assignColors(kept.length ? kept : defaultLines(data.series), this.colors)
      this.data = data
    },

    async load() {
      if (this.preset) return this.show(this.preset)
      const request = ++this.request
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(`/api/marketing/projects/${this.projectId}/visibility/trends`, {
          query: { ...this.query, split: this.split, subject: this.subject },
        })
        if (request !== this.request) return
        this.show(response.data)
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Failed to load the trend')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
  },
}
</script>
