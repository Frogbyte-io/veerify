<template>
  <span class="inline-flex items-center gap-2 text-xs text-muted-foreground">
    <span v-if="only !== 'priority'" class="inline-flex items-center gap-1" :title="typeLabel" :data-type="type">
      <Icon :name="typeStyle.icon" :class="['h-3.5 w-3.5', typeStyle.color]" aria-hidden="true" />
      <span :class="{ 'sr-only': !labels }">{{ typeLabel }}</span>
    </span>
    <span
      v-if="only !== 'type' && (priority !== 'none' || labels)"
      class="inline-flex items-center gap-1"
      :title="priorityLabel"
      :data-priority="priority"
    >
      <!--
        Low, Medium and High as three signal bars with 1, 2 or 3 filled: Lucide's signal-low alone is one tiny bar that
        reads like a comma next to text. The empty bars stay faintly visible so every level has the same shape.
      -->
      <svg
        v-if="priorityBars"
        viewBox="0 0 14 14"
        :class="['h-3.5 w-3.5 shrink-0', priorityStyle.color]"
        aria-hidden="true"
        :data-bars="priorityBars"
      >
        <rect
          v-for="bar in 3"
          :key="bar"
          :x="bar * 4 - 3"
          :y="12 - bar * 3.5"
          width="2.5"
          :height="bar * 3.5"
          rx="0.75"
          fill="currentColor"
          :opacity="bar <= priorityBars ? 1 : 0.25"
        />
      </svg>
      <Icon
        v-else
        :name="priorityStyle.icon"
        :class="['h-3.5 w-3.5 shrink-0', priorityStyle.color]"
        aria-hidden="true"
      />
      <span :class="{ 'sr-only': !labels }">{{ priorityLabel }}</span>
    </span>
  </span>
</template>

<script>
import { TASK_PRIORITY_LABELS, TASK_TYPE_LABELS } from '~/lib/tasks'

const TYPE_STYLES = {
  bug: { icon: 'lucide:bug', color: 'text-red-600 dark:text-red-400' },
  story: { icon: 'lucide:bookmark', color: 'text-emerald-600 dark:text-emerald-400' },
  task: { icon: 'lucide:square-check', color: 'text-sky-600 dark:text-sky-400' },
}

const PRIORITY_STYLES = {
  none: { icon: 'lucide:minus', color: 'text-muted-foreground' },
  low: { bars: 1, color: 'text-muted-foreground' },
  medium: { bars: 2, color: 'text-amber-600 dark:text-amber-400' },
  high: { bars: 3, color: 'text-orange-600 dark:text-orange-400' },
  urgent: { icon: 'lucide:circle-alert', color: 'text-red-600 dark:text-red-400' },
}

/** A task's type and priority as small icons, optionally with labels. */
export default {
  name: 'TaskMeta',
  props: {
    type: { type: String, default: 'task' },
    priority: { type: String, default: 'none' },
    labels: { type: Boolean, default: false },
    /** 'type' or 'priority' to show just one of them */
    only: { type: String, default: '' },
  },
  computed: {
    typeStyle() {
      return TYPE_STYLES[this.type] || TYPE_STYLES.task
    },
    priorityStyle() {
      return PRIORITY_STYLES[this.priority] || PRIORITY_STYLES.none
    },
    priorityBars() {
      return this.priorityStyle.bars || 0
    },
    typeLabel() {
      return TASK_TYPE_LABELS[this.type] || this.type
    },
    priorityLabel() {
      return TASK_PRIORITY_LABELS[this.priority] || this.priority
    },
  },
}
</script>
