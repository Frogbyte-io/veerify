<template>
  <!-- Columns keep their width and scroll sideways; the right edge fades while more columns lie that way. -->
  <div
    ref="scroller"
    data-testid="task-cross-board"
    class="snap-x snap-mandatory overflow-x-auto pb-4 sm:snap-none"
    :style="edgeMask"
    :data-more-right="moreRight ? 'true' : undefined"
    @scroll.passive="measure"
  >
    <div class="flex min-w-max gap-4">
      <div
        v-for="column in statuses"
        :key="column.value"
        :data-testid="`task-cross-column-${column.value}`"
        class="flex w-[85vw] max-w-[300px] shrink-0 snap-start flex-col rounded-xl bg-muted/50 sm:w-[280px]"
      >
        <div class="flex items-center gap-2 px-3 pb-1 pt-3">
          <TaskStatusIcon :status="column.value" :size="16" />
          <h3 class="text-sm font-semibold">{{ column.label }}</h3>
          <span class="text-sm tabular-nums text-muted-foreground">{{ columns[column.value]?.length ?? 0 }}</span>
        </div>
        <div class="relative flex-1">
          <VueDraggable
            :key="`${column.value}:${renders[column.value] || 0}`"
            v-model="columns[column.value]"
            :group="{ name: 'cross-tasks', pull: true, put: true }"
            :animation="150"
            :delay="dragDelay"
            :delay-on-touch-only="true"
            :disabled="disabled || selectMode"
            ghost-class="opacity-40"
            :chosen-class="chosenClass"
            class="min-h-[320px] space-y-2 p-2"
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
                <span class="max-w-[8rem] truncate" :data-testid="`task-card-project-${task.key}`">{{
                  projectLabel(task)
                }}</span>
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
      moreRight: false,
      /** Bumped per column after a drop touched it: that list is drawn again from the model (`redraw`). */
      renders: {},
      resizeObserver: null,
    }
  },
  computed: {
    /**
     * Fades the right edge while more columns lie that way, so a cut-off column reads as "scroll for more". Not while
     * dragging: the mask would also fade Sortable's drag image, which is drawn inside the board.
     */
    edgeMask() {
      if (!this.moreRight || this.dragging) return undefined
      const mask = 'linear-gradient(to right, #000 calc(100% - 32px), transparent 100%)'
      return { maskImage: mask, WebkitMaskImage: mask }
    },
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
  mounted() {
    this.measure()
    if (typeof ResizeObserver === 'function' && this.$refs.scroller) {
      this.resizeObserver = new ResizeObserver(() => this.measure())
      this.resizeObserver.observe(this.$refs.scroller)
    }
  },
  beforeUnmount() {
    this.resizeObserver?.disconnect()
  },
  methods: {
    /**
     * Sortable moved the card's element itself; after a drop across columns a copy of it could stay behind in the
     * column it left, outside Vue's list (shown twice, and the next drag there took the wrong card). Drawing the
     * columns the drop touched again from the model leaves no such copy.
     */
    redraw(statuses) {
      const next = { ...this.renders }
      for (const status of new Set(statuses)) if (status) next[status] = (next[status] || 0) + 1
      this.renders = next
    },
    measure() {
      const el = this.$refs.scroller
      if (!el) return
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      if (right !== this.moreRight) this.moreRight = right
    },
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
        this.redraw([fromStatus, toStatus])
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
      this.redraw([fromStatus, toStatus])
    },
  },
}
</script>
