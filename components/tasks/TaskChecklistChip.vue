<template>
  <span
    v-if="text"
    class="inline-flex shrink-0 items-center gap-1"
    :class="complete ? 'text-success' : ''"
    :title="`Checklist: ${summary.done} of ${summary.total} done`"
    data-testid="task-checklist-chip"
  >
    <Icon name="lucide:list-checks" class="h-3.5 w-3.5" aria-hidden="true" />
    <span class="font-mono">{{ text }}</span>
  </span>
</template>

<script>
import { checklistChipText } from '~/lib/task-checklist'

/** `n/m` of a task's checklist on rows and cards (Stage 12B); nothing without a checklist. */
export default {
  name: 'TaskChecklistChip',
  props: {
    /** The task DTO's `checklist` (`{ done, total }`). */
    summary: { type: Object, default: null },
  },
  computed: {
    text() {
      return checklistChipText(this.summary)
    },
    complete() {
      return Boolean(this.summary && this.summary.total && this.summary.done === this.summary.total)
    },
  },
}
</script>
