<template>
  <!-- A compact card (Stage 11): status circle, title, one meta line; actions on hover (phones: long press). -->
  <div
    class="group cursor-grab select-none rounded-lg border bg-background p-2.5 text-sm [-webkit-touch-callout:none] [&.task-card-chosen]:shadow-lg transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
    :class="{ 'border-primary bg-primary-soft': selected }"
    tabindex="0"
    :data-testid="`task-card-${task.key}`"
    :data-task-id="task.id"
    @click.capture="blockLinkInSelectMode"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchEnd"
    @contextmenu="onContextMenu"
    @click="selectMode ? $emit('select', task) : $emit('open', task)"
    @keydown.enter.self="$emit('open', task)"
  >
    <div class="flex items-start gap-2">
      <Checkbox
        v-if="selectMode"
        class="mt-0.5"
        :model-value="selected"
        :aria-label="`Select ${task.key}`"
        :data-testid="`task-select-${task.key}`"
        @update:model-value="$emit('select', task)"
        @click.stop
        @pointerdown.stop
        @mousedown.stop
        @touchstart.stop
      />
      <span v-if="quickDone" class="mt-px flex shrink-0">
        <TaskDoneCheck :task="task" @toggle="$emit('toggle-done', task)" />
      </span>
      <div class="min-w-0 flex-1 space-y-1.5">
        <h4 class="line-clamp-3 text-[13.5px] font-semibold leading-snug">
          <!-- A real link for keyboard users; not draggable itself, so dragging the card still works. -->
          <NuxtLink
            :to="to"
            draggable="false"
            class="hover:underline focus-visible:underline focus-visible:outline-none"
            :class="{ 'text-muted-foreground line-through decoration-border': task.status === 'done' }"
            :data-testid="`task-card-link-${task.key}`"
            @click.stop="selectMode && $emit('select', task)"
            >{{ task.title }}</NuxtLink
          >
        </h4>
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span class="font-mono">{{ task.key }}</span>
          <slot name="chip" />
          <TaskDueDate v-if="task.dueDate" :date="task.dueDate" :status="task.status" prefix class="shrink-0" />
          <TaskStateChips :task="task" class="max-w-full" />
          <TaskMeta v-if="task.priority !== 'none'" :priority="task.priority" only="priority" labels />
          <TaskChecklistChip :summary="task.checklist" />
          <Icon
            v-if="task.recurrence"
            name="lucide:repeat"
            class="h-3.5 w-3.5"
            :title="repeatLabel"
            data-testid="task-card-repeat"
          />
          <span v-if="task.epic" class="max-w-[9rem] truncate" :title="task.epic.key" data-testid="task-card-epic">{{
            task.epic.title
          }}</span>
        </div>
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
      </div>
      <div class="flex shrink-0 flex-col items-end gap-1">
        <Button
          variant="ghost"
          size="icon"
          class="-mr-1 -mt-1 h-6 w-6 text-muted-foreground sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
          :aria-label="`Actions for ${task.key}`"
          :data-testid="`task-actions-${task.key}`"
          @click.stop.prevent="$emit('actions', task)"
          @pointerdown.stop
          @mousedown.stop
        >
          <Icon name="lucide:ellipsis" class="h-4 w-4" />
        </Button>
        <!-- More buttons from the board that shows the card (the People board's Assign). -->
        <slot name="actions" />
        <TaskAssignees v-if="task.assignees.length" :assignees="task.assignees" />
      </div>
    </div>
  </div>
</template>

<script>
import { LONG_PRESS_MS, longPressMoved, TASK_CARD_CHOSEN_CLASS, TASK_DRAG_START } from '~/lib/task-gestures'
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
  emits: ['open', 'toggle-done', 'select', 'actions'],
  data() {
    return { press: null, pressTimer: null, pressToken: 0, swallowClick: false, actionsAt: 0 }
  },
  beforeUnmount() {
    this.cancelPress()
  },
  methods: {
    openActions() {
      // Android also sends contextmenu for a long press: one sheet per press.
      if (Date.now() - this.actionsAt < 800) return
      this.actionsAt = Date.now()
      this.$emit('actions', this.task)
    },
    /**
     * A long press (held still for 500 ms with one finger) opens the action sheet; moving first is a drag or a
     * scroll, and a second finger cancels it. Each press gets a token: a timer of an earlier press does nothing.
     */
    onTouchStart(event) {
      this.swallowClick = false
      clearTimeout(this.pressTimer)
      this.pressToken++
      this.press = null
      if (this.selectMode || event.touches.length !== 1) return
      const point = event.touches[0]
      const token = this.pressToken
      this.press = { x: point.clientX, y: point.clientY, at: Date.now() }
      // Cleanup that still runs if the card's element is replaced while the finger is down.
      this.bindPressTarget(event.target, token)
      // A second finger anywhere, or the board starting a real drag, ends the press.
      document.addEventListener('touchstart', this.onOtherTouch, { capture: true, passive: true })
      window.addEventListener(TASK_DRAG_START, this.cancelPress)
      this.pressTimer = setTimeout(() => {
        if (token !== this.pressToken || !this.press) return
        this.cancelPress()
        this.swallowClick = true
        // A held card is "chosen" by the board's drag (touch delay): end that, so a move after the sheet opens
        // does not drag the card behind it.
        document.dispatchEvent(new Event('touchcancel'))
        this.openActions()
      }, LONG_PRESS_MS)
    },
    onTouchMove(event) {
      if (!this.press) return
      const point = event.touches[0]
      const dx = point.clientX - this.press.x
      const dy = point.clientY - this.press.y
      // Once the board has picked the card up (after its touch delay), any movement drags it: decided here, before
      // the board's own deferred start event. Not picked up (moved too early, not on a board): the 8 px slop applies.
      const chosen = Boolean(this.$el?.classList?.contains(TASK_CARD_CHOSEN_CLASS))
      const dragging = chosen && (dx !== 0 || dy !== 0)
      if (event.touches.length !== 1 || dragging || longPressMoved(dx, dy)) this.cancelPress()
    },
    /** The touch ends on the element it started on, even after that element left the page: the press ends too. */
    bindPressTarget(target, token) {
      if (!target?.addEventListener) return
      const end = () => {
        target.removeEventListener('touchend', end)
        target.removeEventListener('touchcancel', end)
        // After the card's own handlers, which normally end the press first.
        setTimeout(() => {
          if (token === this.pressToken && this.press) this.cancelPress()
        })
      }
      target.addEventListener('touchend', end)
      target.addEventListener('touchcancel', end)
    },
    onTouchEnd(event) {
      this.cancelPress()
      if (!this.swallowClick) return
      // The sheet opened under the finger: the click the browser makes from this touch would land on it.
      if (event?.cancelable) event.preventDefault()
      setTimeout(() => (this.swallowClick = false), 400)
    },
    onOtherTouch(event) {
      if (event.touches.length > 1) this.cancelPress()
    },
    cancelPress() {
      document.removeEventListener('touchstart', this.onOtherTouch, { capture: true })
      window.removeEventListener(TASK_DRAG_START, this.cancelPress)
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      this.pressToken++
      this.press = null
    },
    onContextMenu(event) {
      if (this.selectMode) return
      // A right-click on the title keeps the browser's link menu; a touch long press always opens the sheet.
      if (event.pointerType !== 'touch' && event.target?.closest?.('a')) return
      event.preventDefault()
      this.openActions()
    },
    /** In select mode the title selects too, instead of opening the task (runs before the link navigates). */
    blockLinkInSelectMode(event) {
      // The click that ends a long press must not open the task.
      if (this.swallowClick) {
        this.swallowClick = false
        event.preventDefault()
        event.stopPropagation()
        return
      }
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
