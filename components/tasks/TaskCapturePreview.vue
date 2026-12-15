<template>
  <!-- What quick add will do with the line: where it goes, who, when, priority; tags that matched nobody. -->
  <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs" data-testid="task-capture-preview">
    <span :class="chipClass" data-testid="task-capture-preview-destination">
      <Icon :name="destinationIcon" class="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {{ destinationLabel }}
    </span>
    <span
      v-for="person in capture.assignees"
      :key="person.userId"
      :class="chipClass"
      :data-testid="`task-capture-preview-person-${person.userId}`"
    >
      <Icon name="lucide:user" class="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {{ person.name }}
    </span>
    <span
      v-if="capture.dueDate"
      :class="chipClass"
      :title="capture.dueText || ''"
      data-testid="task-capture-preview-due"
    >
      <Icon name="lucide:calendar" class="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {{ dateLabel }}
    </span>
    <span v-if="capture.priority" :class="chipClass" data-testid="task-capture-preview-priority">
      <Icon name="lucide:signal" class="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {{ priorityLabel }}
    </span>
    <span v-if="capture.unresolved.length" class="text-muted-foreground" data-testid="task-capture-preview-unresolved">
      {{ capture.unresolved.join(', ') }} matched nobody (kept in the title)
    </span>
  </div>
</template>

<script>
import { captureDateLabel } from '~/lib/task-capture'
import { TASK_PRIORITY_LABELS } from '~/lib/tasks'

/** Chips for a parsed quick-add line (`lib/task-capture.ts`), under My focus's input and in the ⌘K palette. */
export default {
  name: 'TaskCapturePreview',
  props: {
    capture: { type: Object, required: true },
    /** `personal`, `project` or `workspace` (`captureDestination`). */
    destinationKind: { type: String, default: 'personal' },
    destinationLabel: { type: String, default: 'Personal' },
    today: { type: String, required: true },
  },
  data() {
    return {
      chipClass: 'inline-flex h-6 max-w-[14rem] items-center gap-1 truncate rounded-full border bg-background px-2',
    }
  },
  computed: {
    destinationIcon() {
      return this.destinationKind === 'personal' ? 'lucide:lock' : 'lucide:folder'
    },
    dateLabel() {
      return captureDateLabel(this.capture.dueDate, this.today)
    },
    priorityLabel() {
      return TASK_PRIORITY_LABELS[this.capture.priority] || this.capture.priority
    },
  },
}
</script>
