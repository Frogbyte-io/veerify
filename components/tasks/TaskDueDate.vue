<template>
  <span
    v-if="date"
    :class="['inline-flex items-center gap-1 whitespace-nowrap text-xs', toneClass]"
    :title="title"
    :data-tone="tone || 'none'"
    data-testid="task-due"
  >
    <Icon :name="tone === 'overdue' ? 'lucide:clock-alert' : 'lucide:calendar'" class="h-3.5 w-3.5" />
    {{ label }}
  </span>
</template>

<script>
import { dueTone, formatDueDate } from '~/lib/task-due'
import { todayInZone } from '~/lib/task-timeline'

/** A task's due date: red when overdue, amber when due today (in the viewer's timezone). */
export default {
  name: 'TaskDueDate',
  props: {
    date: { type: String, default: null },
    status: { type: String, default: 'todo' },
    /** Prefix "Due" (cards); lists have a Due column instead. */
    prefix: { type: Boolean, default: false },
  },
  computed: {
    today() {
      return todayInZone()
    },
    tone() {
      return dueTone({ dueDate: this.date, status: this.status }, this.today)
    },
    label() {
      const date = formatDueDate(this.date, this.today)
      return this.prefix ? `Due ${date}` : date
    },
    title() {
      if (this.tone === 'overdue') return `Overdue: due ${this.date}`
      return this.tone === 'today' ? 'Due today' : `Due ${this.date}`
    },
    toneClass() {
      if (this.tone === 'overdue') return 'font-medium text-red-600 dark:text-red-400'
      if (this.tone === 'today') return 'font-medium text-amber-600 dark:text-amber-400'
      return 'text-muted-foreground'
    },
  },
}
</script>
