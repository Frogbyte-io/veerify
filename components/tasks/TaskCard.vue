<template>
  <Card
    class="group cursor-grab select-none transition-all hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
    :class="{ 'border-primary bg-primary/5': selected }"
    tabindex="0"
    :data-testid="`task-card-${task.key}`"
    :data-task-id="task.id"
    @click.capture="blockLinkInSelectMode"
    @click="selectMode ? $emit('select', task) : $emit('open', task)"
    @keydown.enter.self="$emit('open', task)"
  >
    <CardContent class="space-y-3 p-4">
      <div class="flex items-center justify-between gap-2">
        <span class="inline-flex min-w-0 items-center gap-2">
          <Checkbox
            v-if="selectMode"
            :model-value="selected"
            :aria-label="`Select ${task.key}`"
            :data-testid="`task-select-${task.key}`"
            @update:model-value="$emit('select', task)"
            @click.stop
            @pointerdown.stop
            @mousedown.stop
            @touchstart.stop
          />
          <TaskDoneCheck v-if="quickDone" :task="task" @toggle="$emit('toggle-done', task)" />
          <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
          <slot name="chip" />
        </span>
        <span class="inline-flex items-center gap-2">
          <Icon
            v-if="task.recurrence"
            name="lucide:repeat"
            class="h-3.5 w-3.5 text-muted-foreground"
            :title="repeatLabel"
            data-testid="task-card-repeat"
          />
          <TaskMeta :type="task.type" :priority="task.priority" />
        </span>
      </div>
      <h4 class="line-clamp-3 text-sm font-medium leading-tight">
        <!-- A real link for keyboard users; not draggable itself, so dragging the card still works. -->
        <NuxtLink
          :to="to"
          draggable="false"
          class="hover:underline focus-visible:underline focus-visible:outline-none"
          :data-testid="`task-card-link-${task.key}`"
          @click.stop="selectMode && $emit('select', task)"
          >{{ task.title }}</NuxtLink
        >
      </h4>
      <div v-if="task.labels?.length" class="flex flex-wrap items-center gap-1" data-testid="task-card-labels">
        <TaskLabelChip v-for="label in shownLabels" :key="label.id" :label="label" />
        <span
          v-if="hiddenLabels.length"
          class="text-xs text-muted-foreground"
          :title="hiddenLabels.map((label) => label.name).join(', ')"
          data-testid="task-card-labels-more"
          >+{{ hiddenLabels.length }}</span
        >
      </div>
      <TaskGithubBadges v-if="task.github" :github="task.github" />
      <div v-if="task.epic || task.assignees.length || task.dueDate" class="flex items-center justify-between gap-2">
        <TaskDueDate v-if="task.dueDate" :date="task.dueDate" :status="task.status" prefix class="shrink-0" />
        <span
          v-if="task.epic"
          class="truncate rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
          :title="task.epic.key"
          data-testid="task-card-epic"
          >{{ task.epic.title }}</span
        >
        <TaskAssignees v-if="task.assignees.length" class="ml-auto" :assignees="task.assignees" />
      </div>
    </CardContent>
  </Card>
</template>

<script>
import { describeRecurrence, parseRecurrence } from '~/lib/task-recurrence'

const CARD_LABELS = 3

/** A task on the board, in the feedback kanban's card style. */
export default {
  name: 'TaskCard',
  props: {
    task: { type: Object, required: true },
    /** Route of the task page (with the board's `from` query). */
    to: { type: [String, Object], required: true },
    /** Shows the round Done checkbox (`toggle-done`). */
    quickDone: { type: Boolean, default: false },
    /** Select mode: a click selects (`select`) instead of opening. */
    selectMode: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
  },
  emits: ['open', 'toggle-done', 'select'],
  methods: {
    /** In select mode the title selects too, instead of opening the task (runs before the link navigates). */
    blockLinkInSelectMode(event) {
      if (this.selectMode && event.target?.closest?.('a')) event.preventDefault()
    },
  },
  computed: {
    /** Up to three chips, then `+N`. */
    shownLabels() {
      return (this.task.labels || []).slice(0, CARD_LABELS)
    },
    hiddenLabels() {
      return (this.task.labels || []).slice(CARD_LABELS)
    },
    repeatLabel() {
      return describeRecurrence(parseRecurrence(this.task.recurrence), { dated: Boolean(this.task.dueDate) })
    },
  },
}
</script>
