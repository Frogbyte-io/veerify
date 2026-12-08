<template>
  <li
    class="group relative overflow-hidden border-b last:border-0"
    :data-task-id="task.id"
    :data-testid="testid || `task-row-${task.key}`"
  >
    <!-- Revealed under the row while it is swiped: Done on the left, Delete on the right. -->
    <div v-if="offset !== 0" class="absolute inset-0 flex" aria-hidden="true" data-testid="task-swipe-actions">
      <div
        v-if="offset > 0"
        class="flex items-center gap-2 bg-success px-4 text-sm font-medium text-success-foreground"
        :style="{ width: `${offset}px` }"
      >
        <Icon :name="task.status === 'done' ? 'lucide:rotate-ccw' : 'lucide:check'" class="h-4 w-4 shrink-0" />
        <span class="truncate">{{ task.status === 'done' ? 'Reopen' : 'Done' }}</span>
      </div>
      <div v-else class="ml-auto flex items-center justify-end bg-destructive" :style="{ width: `${-offset}px` }">
        <button
          type="button"
          tabindex="-1"
          class="flex h-full items-center gap-2 px-4 text-sm font-medium text-white"
          :data-testid="`task-swipe-delete-${task.key}`"
          @click.stop="commitDelete"
        >
          <Icon name="lucide:trash-2" class="h-4 w-4 shrink-0" />
          <span class="truncate">Delete</span>
        </button>
      </div>
    </div>

    <div
      class="relative flex min-h-11 touch-pan-y items-center gap-3 bg-card px-4 py-2 text-sm [-webkit-touch-callout:none] hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
      :class="[{ 'bg-primary/5': selectMode && selected }, sliding ? 'transition-transform duration-200' : '']"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)` } : undefined"
      tabindex="0"
      :aria-selected="selectMode ? (selected ? 'true' : 'false') : undefined"
      :data-task-id="task.id"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="reset"
      @contextmenu="onContextMenu"
      @click.capture="onClickCapture"
      @click="selectMode && $emit('select', task)"
    >
      <Checkbox
        v-if="selectMode"
        :model-value="selected"
        :aria-label="`Select ${task.key}`"
        :data-testid="`task-select-${task.key}`"
        @update:model-value="$emit('select', task)"
        @click.stop
      />
      <TaskDoneCheck v-if="quickDone" :task="task" @toggle="$emit('toggle-done', task)" />
      <span class="w-16 shrink-0 font-mono text-xs text-muted-foreground sm:w-20">{{ task.key }}</span>
      <NuxtLink
        :to="to"
        draggable="false"
        class="min-w-0 flex-1 truncate font-medium hover:underline"
        :class="{ 'text-muted-foreground line-through': task.status === 'done' }"
        :data-testid="`${linkTestid || 'task-row-link'}-${task.key}`"
        >{{ task.title }}</NuxtLink
      >
      <span v-if="secondary" class="hidden shrink-0 whitespace-nowrap text-muted-foreground sm:inline">
        {{ secondary }}
      </span>
      <span class="hidden shrink-0 md:inline-flex"><TaskMeta :priority="task.priority" only="priority" labels /></span>
      <TaskDueDate :date="task.dueDate" :status="task.status" class="shrink-0" />
      <span class="hidden shrink-0 sm:flex"><TaskAssignees :assignees="task.assignees || []" /></span>
      <Button
        variant="ghost"
        size="icon"
        class="h-7 w-7 shrink-0 text-muted-foreground"
        :aria-label="`Actions for ${task.key}`"
        :data-testid="`task-actions-${task.key}`"
        @click.stop.prevent="$emit('actions', task)"
      >
        <Icon name="lucide:ellipsis" class="h-4 w-4" />
      </Button>
    </div>
  </li>
</template>

<script>
import {
  LONG_PRESS_MS,
  longPressMoved,
  prefersReducedMotion,
  swipeAxis,
  swipeOffset,
  swipeOutcome,
  SWIPE_REVEAL_PX,
} from '~/lib/task-gestures'

/**
 * One task row of a list. Touch only: swipe right ticks it done (or reopens it), swipe left past 60 % deletes it and
 * a shorter swipe leaves its Delete button showing; a long press (or "…", or a right-click) asks for the action
 * sheet. A swipe locks to one axis after 10 px, so vertical scrolling is never taken over. The checkbox and the "…"
 * menu do the same things for pointers and keyboards.
 */
export default {
  name: 'TaskRow',
  props: {
    task: { type: Object, required: true },
    to: { type: [String, Object], required: true },
    quickDone: { type: Boolean, default: true },
    selectMode: { type: Boolean, default: false },
    selected: { type: Boolean, default: false },
    /** Shown on wider screens: the project or the status. */
    secondary: { type: String, default: '' },
    testid: { type: String, default: '' },
    linkTestid: { type: String, default: '' },
  },
  emits: ['toggle-done', 'select', 'actions', 'delete'],
  data() {
    return {
      offset: 0,
      sliding: false,
      touch: null,
      pressTimer: null,
      // A long press opened the sheet: the click that follows the touch must not open the task.
      swallowClick: false,
      actionsAt: 0,
    }
  },
  beforeUnmount() {
    clearTimeout(this.pressTimer)
  },
  methods: {
    width() {
      return this.$el?.getBoundingClientRect?.().width || 0
    },
    animate() {
      this.sliding = !prefersReducedMotion()
    },
    openActions() {
      // Android also sends contextmenu for a long press: one sheet per press.
      if (Date.now() - this.actionsAt < 800) return
      this.actionsAt = Date.now()
      this.$emit('actions', this.task)
    },
    onTouchStart(event) {
      this.swallowClick = false
      if (event.touches.length !== 1) return
      const point = event.touches[0]
      this.touch = { x: point.clientX, y: point.clientY, axis: null, start: this.offset }
      this.sliding = false
      clearTimeout(this.pressTimer)
      if (this.selectMode) return
      this.pressTimer = setTimeout(() => {
        this.pressTimer = null
        if (!this.touch || this.touch.axis) return
        this.swallowClick = true
        this.touch = null
        this.openActions()
      }, LONG_PRESS_MS)
    },
    onTouchMove(event) {
      if (!this.touch) return
      const point = event.touches[0]
      const dx = point.clientX - this.touch.x
      const dy = point.clientY - this.touch.y
      if (this.pressTimer && longPressMoved(dx, dy)) {
        clearTimeout(this.pressTimer)
        this.pressTimer = null
      }
      if (!this.touch.axis) this.touch.axis = swipeAxis(dx, dy)
      // Scrolling, or select mode: the row stays put for the rest of this touch.
      if (this.touch.axis !== 'x' || this.selectMode) return
      this.offset = swipeOffset(this.touch.start + dx, this.width())
    },
    onTouchEnd() {
      if (this.swallowClick) setTimeout(() => (this.swallowClick = false), 400)
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      const touch = this.touch
      this.touch = null
      if (!touch || touch.axis !== 'x') {
        // A tap elsewhere on an open row closes it.
        if (touch && this.offset !== 0 && !touch.axis) this.close()
        return
      }
      // The swipe ends in a click on the row: it must not open the task.
      this.swallowClick = true
      setTimeout(() => (this.swallowClick = false), 400)
      const outcome = swipeOutcome(this.offset, this.width())
      this.animate()
      if (outcome === 'done') {
        this.offset = 0
        this.$emit('toggle-done', this.task)
      } else if (outcome === 'delete') {
        this.commitDelete()
      } else if (outcome === 'reveal') {
        this.offset = -SWIPE_REVEAL_PX
      } else {
        this.offset = 0
      }
    },
    commitDelete() {
      this.animate()
      this.offset = -this.width()
      this.$emit('delete', this.task)
      // The row leaves the list; if the delete is refused it comes back closed.
      setTimeout(() => this.reset(), 250)
    },
    close() {
      this.animate()
      this.offset = 0
    },
    reset() {
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      this.touch = null
      this.sliding = false
      this.offset = 0
    },
    onContextMenu(event) {
      if (this.selectMode) return
      event.preventDefault()
      this.openActions()
    },
    onClickCapture(event) {
      if (this.swallowClick) {
        this.swallowClick = false
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (this.offset !== 0) {
        event.preventDefault()
        event.stopPropagation()
        this.close()
        return
      }
      // Select mode: a click on the title selects the row (bubbling to it) instead of opening the task.
      if (this.selectMode && event.target?.closest?.('a')) event.preventDefault()
    },
  },
}
</script>
