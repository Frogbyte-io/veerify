<template>
  <div class="space-y-1">
    <div class="flex h-2 overflow-hidden rounded-full bg-muted" role="img" :aria-label="summary">
      <div
        v-for="part in parts"
        :key="part.status"
        :class="part.color"
        :style="{ width: `${part.percent}%` }"
        :title="`${part.label}: ${part.count}`"
      />
    </div>
    <p class="text-xs text-muted-foreground" data-testid="epic-progress-text">{{ summary }}</p>
  </div>
</template>

<script>
import { TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'

const COLORS = {
  backlog: 'bg-muted-foreground/30',
  todo: 'bg-slate-400',
  in_progress: 'bg-blue-500',
  review: 'bg-amber-500',
  done: 'bg-emerald-500',
}

/** An epic's tasks by status as a stacked bar, with "n of m done". */
export default {
  name: 'TaskEpicProgress',
  props: {
    counts: { type: Object, required: true },
    total: { type: Number, required: true },
  },
  computed: {
    parts() {
      if (!this.total) return []
      return TASK_STATUSES.filter((status) => this.counts[status] > 0).map((status) => ({
        status,
        label: TASK_STATUS_LABELS[status],
        count: this.counts[status],
        percent: (this.counts[status] / this.total) * 100,
        color: COLORS[status],
      }))
    },
    summary() {
      return this.total ? `${this.counts.done || 0} of ${this.total} done` : 'No tasks yet'
    },
  },
}
</script>
