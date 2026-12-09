<template>
  <div data-testid="task-cross-board" class="snap-x snap-mandatory overflow-x-auto pb-4 sm:snap-none">
    <div class="flex min-w-max gap-4">
      <div
        v-for="column in statuses"
        :key="column.value"
        :data-testid="`task-cross-column-${column.value}`"
        class="flex w-[80vw] max-w-[300px] shrink-0 snap-start flex-col rounded-xl border bg-muted/30 sm:w-[300px]"
      >
        <div class="flex items-center justify-between rounded-t-xl border-b bg-card/50 p-3">
          <h3 class="text-sm font-semibold">{{ column.label }}</h3>
          <Badge variant="secondary" class="font-mono">{{ columns[column.value]?.length ?? 0 }}</Badge>
        </div>
        <div class="relative flex-1">
          <VueDraggable
            v-model="columns[column.value]"
            :group="{ name: 'cross-tasks', pull: true, put: true }"
            :animation="150"
            :delay="dragDelay"
            :delay-on-touch-only="true"
            :disabled="disabled || selectMode"
            ghost-class="opacity-40"
            :chosen-class="chosenClass"
            class="min-h-[320px] space-y-3 p-3"
            :data-status="column.value"
            @start="onDragStart"
            @end="onDragEnd"
          >
            <TaskCard
              v-for="task in columns[column.value]"
              :key="task.id"
              :task="task"
              :to="taskLink(task)"
              quick-done
              :select-mode="selectMode"
              :selected="selectedIds.includes(task.id)"
              @open="openTask"
              @toggle-done="$emit('toggle-done', $event)"
              @select="$emit('select', $event)"
              @actions="$emit('actions', $event)"
            >
              <template #chip>
                <span
                  class="max-w-[120px] truncate rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
                  :data-testid="`task-card-project-${task.key}`"
                  >{{ projectLabel(task) }}</span
                >
              </template>
            </TaskCard>
          </VueDraggable>
          <div
            v-if="!columns[column.value]?.length"
            class="pointer-events-none absolute inset-0 flex items-start justify-center p-3"
          >
            <div
              class="flex h-24 w-full items-center justify-center rounded-lg border-2 border-dashed text-sm text-muted-foreground"
            >
              Drop here
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { VueDraggable } from 'vue-draggable-plus'
import { BOARD_TOUCH_DRAG_DELAY_MS, TASK_CARD_CHOSEN_CLASS, TASK_DRAG_START } from '~/lib/task-gestures'
import { TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'
import { crossBoardColumns, crossDropIsStale, crossMoveAnchors, projectLabelAmong } from '~/lib/tasks-view'

/**
 * The board of My tasks and All projects: one column per status across projects, each project's cards kept
 * together. Dropping a card changes its status (and order among its own project's cards) through the task's own
 * project; it never moves a task to another project. Emits `move(task, status, anchors)`; the page writes it.
 */
export default {
  name: 'TaskCrossBoard',
  components: { VueDraggable },
  props: {
    tasks: { type: Array, required: true },
    projects: { type: Array, default: () => [] },
    taskLink: { type: Function, required: true },
    selectMode: { type: Boolean, default: false },
    selectedIds: { type: Array, default: () => [] },
    /** No dragging (the action sheet is open). */
    disabled: { type: Boolean, default: false },
  },
  emits: ['move', 'toggle-done', 'select', 'actions'],
  data() {
    return {
      columns: crossBoardColumns([], []),
      dragging: false,
      dragDelay: BOARD_TOUCH_DRAG_DELAY_MS,
      chosenClass: TASK_CARD_CHOSEN_CLASS,
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
    }
  },
  watch: {
    tasks: {
      handler() {
        // A drag owns the arrays Sortable is moving: the new list is laid out once it ends.
        if (!this.dragging) this.layout()
      },
      immediate: true,
    },
    projects() {
      if (!this.dragging) this.layout()
    },
  },
  methods: {
    layout() {
      this.columns = crossBoardColumns(
        this.tasks.map((task) => ({ ...task })),
        this.projects
      )
    },
    projectLabel(task) {
      if (!task.projectId) return 'Personal'
      const project = this.projects.find((item) => item.id === task.projectId)
      return project ? projectLabelAmong(project, this.projects) : 'Project'
    },
    openTask(task) {
      navigateTo(this.taskLink(task))
    },
    onDragStart() {
      this.dragging = true
      // A card held for its long press is being dragged after all: no sheet.
      window.dispatchEvent(new CustomEvent(TASK_DRAG_START))
    },
    onDragEnd(evt) {
      this.dragging = false
      const toStatus = evt.to?.dataset?.status
      const fromStatus = evt.from?.dataset?.status
      const movedId = evt.item?.dataset?.taskId
      const column = (toStatus && this.columns[toStatus]) || []
      const index = column.findIndex((task) => task.id === movedId)
      const unchanged = toStatus === fromStatus && evt.oldIndex === evt.newIndex
      if (!toStatus || index === -1 || unchanged) {
        this.layout()
        return
      }
      const task = this.tasks.find((item) => item.id === movedId)
      const anchors = crossMoveAnchors(column, index)
      // The list changed during the drag (someone else moved or transferred the card, or a neighbour left): this drop
      // was made on a board that no longer exists, so it is dropped instead of undoing their change.
      const stale = crossDropIsStale({
        dragged: column[index],
        fromStatus,
        toStatus,
        anchors,
        live: (id) => this.tasks.find((item) => item.id === id),
      })
      this.layout()
      if (!stale) this.$emit('move', task, toStatus, anchors)
    },
  },
}
</script>
