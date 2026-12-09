<template>
  <li
    class="group relative overflow-hidden border-b last:border-0"
    :data-task-id="task.id"
    :data-testid="testid || `task-row-${task.key}`"
  >
    <!-- Revealed under the row while it is swiped: Done on the left, Assign on the right (Stage 11). -->
    <div v-if="offset !== 0" class="absolute inset-0 flex" aria-hidden="true" data-testid="task-swipe-actions">
      <div
        v-if="offset > 0"
        class="flex items-center gap-2 bg-success px-4 text-sm font-medium text-success-foreground"
        :style="{ width: `${offset}px` }"
      >
        <Icon name="lucide:check" class="h-4 w-4 shrink-0" />
        <span class="truncate">Done</span>
      </div>
      <div v-else class="ml-auto flex items-center justify-end bg-primary" :style="{ width: `${-offset}px` }">
        <button
          type="button"
          tabindex="-1"
          class="flex h-full items-center gap-2 px-4 text-sm font-medium text-primary-foreground"
          :data-testid="`task-swipe-assign-${task.key}`"
          @click.stop="commitAssign"
        >
          <Icon name="lucide:user-plus" class="h-4 w-4 shrink-0" />
          <span class="truncate">Assign</span>
        </button>
      </div>
    </div>

    <!--
      Phones: a compact issue-list row (status in the gutter, title up to two lines with its key, age top right, one
      meta line). From sm up: one line with the key, title and columns.
    -->
    <div
      class="relative flex touch-pan-y items-start gap-3 bg-card px-4 py-2 text-sm [-webkit-touch-callout:none] hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none sm:min-h-11 sm:items-center"
      :class="[{ 'bg-primary/5': selectMode && selected }, sliding ? 'transition-transform duration-200' : '']"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)` } : undefined"
      tabindex="0"
      :data-task-id="task.id"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="cancelGesture"
      @contextmenu="onContextMenu"
      @click.capture="onClickCapture"
      @click="selectMode && $emit('select', task)"
      @keydown.enter.self="selectMode ? $emit('select', task) : navigateTo(to)"
    >
      <Checkbox
        v-if="selectMode"
        class="mt-0.5 sm:mt-0"
        :model-value="selected"
        :aria-label="`Select ${task.key}`"
        :data-testid="`task-select-${task.key}`"
        @update:model-value="$emit('select', task)"
        @click.stop
      />
      <span v-if="quickDone" class="flex shrink-0 sm:mt-0">
        <TaskDoneCheck :task="task" @toggle="$emit('toggle-done', task)" />
      </span>
      <span class="hidden w-20 shrink-0 font-mono text-xs text-muted-foreground sm:inline">{{ task.key }}</span>
      <div class="min-w-0 flex-1">
        <div class="flex items-start gap-2">
          <NuxtLink
            :to="to"
            draggable="false"
            class="line-clamp-2 min-w-0 flex-1 font-medium leading-snug hover:underline sm:line-clamp-none sm:truncate"
            :class="{ 'text-muted-foreground line-through': task.status === 'done' }"
            :data-testid="`${linkTestid || 'task-row-link'}-${task.key}`"
            >{{ task.title
            }}<span class="ml-1 font-normal text-muted-foreground no-underline sm:hidden">{{
              task.key
            }}</span></NuxtLink
          >
          <span class="shrink-0 pt-0.5 text-xs text-muted-foreground sm:hidden" :title="task.updatedAt">{{ age }}</span>
        </div>
        <div v-if="hasMeta" class="mt-1 flex min-w-0 items-center gap-2 overflow-hidden sm:hidden">
          <span
            v-if="secondary"
            class="max-w-[45%] shrink-0 truncate rounded-full border px-2 py-px text-[11px] leading-4 text-muted-foreground"
            >{{ secondary }}</span
          >
          <a
            v-if="githubRef"
            :href="task.github.url"
            target="_blank"
            rel="noopener"
            class="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground"
            :data-testid="`task-github-link-phone-${task.key}`"
            @click.stop
            ><Icon name="lucide:github" class="h-3 w-3" />{{ githubRef }}</a
          >
          <TaskLabelChip
            v-for="label in phoneLabels"
            :key="label.id"
            :label="label"
            class="max-w-[30%] shrink-0"
            data-testid="task-row-label"
          />
          <span v-if="moreLabels" class="shrink-0 text-[11px] text-muted-foreground">+{{ moreLabels }}</span>
          <TaskMeta v-if="task.priority !== 'none'" :priority="task.priority" only="priority" class="shrink-0" />
          <TaskDueDate :date="task.dueDate" :status="task.status" class="shrink-0" />
          <TaskAssignees v-if="task.assignees?.length" :assignees="task.assignees" class="ml-auto shrink-0" />
        </div>
      </div>
      <span v-if="showLabels && task.labels?.length" class="hidden shrink-0 flex-wrap gap-1 sm:flex">
        <TaskLabelChip v-for="label in task.labels" :key="label.id" :label="label" />
      </span>
      <span v-if="secondary" class="hidden shrink-0 whitespace-nowrap text-muted-foreground sm:inline">
        {{ secondary }}
      </span>
      <span class="hidden shrink-0 md:inline-flex"><TaskMeta :priority="task.priority" only="priority" labels /></span>
      <span class="hidden shrink-0 sm:inline-flex"><TaskDueDate :date="task.dueDate" :status="task.status" /></span>
      <span class="hidden shrink-0 sm:flex"><TaskAssignees :assignees="task.assignees || []" /></span>
      <a
        v-if="githubRef"
        :href="task.github.url"
        target="_blank"
        rel="noopener"
        class="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline sm:inline-flex"
        :title="`${task.github.repoFullName}#${task.github.number}`"
        :data-testid="`task-github-link-${task.key}`"
        @click.stop
      >
        <Icon name="lucide:github" class="h-3.5 w-3.5" />{{ githubRef }}
      </a>
      <Button
        v-if="canAssign"
        variant="ghost"
        size="icon"
        class="hidden h-7 w-7 shrink-0 text-muted-foreground opacity-0 focus:opacity-100 group-hover:opacity-100 sm:inline-flex"
        :aria-label="`Assign ${task.key}`"
        :data-testid="`task-assign-${task.key}`"
        @click.stop.prevent="$emit('assign', task)"
      >
        <Icon name="lucide:user-plus" class="h-4 w-4" />
      </Button>
      <!-- Phones reach these through a long press; the button stays for keyboards and screen readers. -->
      <Button
        variant="ghost"
        size="icon"
        class="h-7 w-7 shrink-0 text-muted-foreground max-sm:sr-only max-sm:focus:not-sr-only"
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
import { shortAge } from '~/lib/tasks-view'

/**
 * One task row of a list. Touch only: swipe right marks it done (a Done task stays Done), swipe left past 60 % asks to
 * assign it and a shorter swipe leaves its Assign button showing; a long press (or "…", or a right-click) asks for the action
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
    /** Label chips on wider screens too (phones always show up to two on the meta line). */
    showLabels: { type: Boolean, default: false },
    linkTestid: { type: String, default: '' },
  },
  emits: ['toggle-done', 'done', 'select', 'actions', 'assign'],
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
  computed: {
    /** `repo#123` of a linked issue (Stage 11: always visible, opens the issue); null without one or while creating it. */
    githubRef() {
      const github = this.task.github
      if (!github?.number || !github.url) return null
      return `${github.repoFullName.split('/').pop()}#${github.number}`
    },
    /** Personal tasks have no assignees; their Assign is the move-and-assign flow (Stage 11C). */
    canAssign() {
      return Boolean(this.task.projectId)
    },
    age() {
      return shortAge(this.task.updatedAt)
    },
    phoneLabels() {
      return (this.task.labels || []).slice(0, 2)
    },
    moreLabels() {
      return Math.max(0, (this.task.labels || []).length - 2)
    },
    hasMeta() {
      return Boolean(
        this.secondary ||
        this.githubRef ||
        this.task.labels?.length ||
        this.task.priority !== 'none' ||
        this.task.dueDate ||
        this.task.assignees?.length
      )
    },
  },
  beforeUnmount() {
    clearTimeout(this.pressTimer)
    this.unwatchOtherTouches()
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
      // A second finger cancels the gesture: nothing a two-finger touch ends in is committed.
      if (event.touches.length !== 1) {
        if (this.touch) this.cancelGesture()
        return
      }
      const point = event.touches[0]
      this.touch = { id: point.identifier, x: point.clientX, y: point.clientY, axis: null, start: this.offset }
      this.watchOtherTouches()
      this.bindTouchTarget(event.target, this.touch)
      this.sliding = false
      clearTimeout(this.pressTimer)
      if (this.selectMode) return
      this.pressTimer = setTimeout(() => {
        this.pressTimer = null
        if (!this.touch || this.touch.axis) return
        this.swallowClick = true
        this.touch = null
        this.unwatchOtherTouches()
        this.openActions()
      }, LONG_PRESS_MS)
    },
    onTouchMove(event) {
      if (!this.touch) return
      const point = [...event.touches].find((item) => item.identifier === this.touch.id)
      if (!point || event.touches.length !== 1) {
        this.cancelGesture()
        return
      }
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
    onTouchEnd(event) {
      this.unwatchOtherTouches()
      // Only the finger that started the gesture ends it.
      if (
        this.touch &&
        !(event?.changedTouches ? [...event.changedTouches] : []).some((item) => item.identifier === this.touch.id)
      ) {
        return
      }
      if (this.swallowClick) setTimeout(() => (this.swallowClick = false), 400)
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      const touch = this.touch
      this.touch = null
      if (!touch || touch.axis !== 'x') {
        // A tap on an open row closes it, and the click that follows must not open the task.
        if (touch && this.offset !== 0 && !touch.axis) {
          this.swallowClick = true
          setTimeout(() => (this.swallowClick = false), 400)
          this.close()
        }
        return
      }
      // Select mode has no swipes: a sideways slip is still a tap that selects (the browser sends no click after one,
      // so the row selects itself and ignores a click that might still follow).
      if (this.selectMode) {
        this.swallowClick = true
        setTimeout(() => (this.swallowClick = false), 400)
        this.$emit('select', this.task)
        return
      }
      // The swipe ends in a click on the row: it must not open the task.
      this.swallowClick = true
      setTimeout(() => (this.swallowClick = false), 400)
      const outcome = swipeOutcome(this.offset, this.width())
      this.animate()
      if (outcome === 'done') {
        this.offset = 0
        // Always Done (a Done task stays Done); reopening is the checkbox's job.
        this.$emit('done', this.task)
      } else if (outcome === 'delete') {
        // A full swipe left assigns (the long-press sheet keeps Delete).
        this.commitAssign()
      } else if (outcome === 'reveal') {
        this.offset = -SWIPE_REVEAL_PX
      } else {
        this.offset = 0
      }
    },
    commitAssign() {
      this.animate()
      this.offset = 0
      this.$emit('assign', this.task)
    },
    /**
     * While a gesture runs, a second finger anywhere on the screen (another row, the header) cancels it; those
     * touches never reach this row's own handlers.
     */
    watchOtherTouches() {
      document.addEventListener('touchstart', this.onOtherTouch, { capture: true, passive: true })
    },
    unwatchOtherTouches() {
      document.removeEventListener('touchstart', this.onOtherTouch, { capture: true })
    },
    /**
     * The touch ends on the element it started on, even after that element left the page (the row re-rendered):
     * a gesture the row never heard end is dropped, and the document listener goes.
     */
    bindTouchTarget(target, touch) {
      if (!target?.addEventListener) return
      const end = () => {
        target.removeEventListener('touchend', end)
        target.removeEventListener('touchcancel', end)
        // After the row's own handlers, which normally end the gesture first.
        setTimeout(() => {
          if (this.touch === touch) this.cancelGesture()
          else if (!this.touch) this.unwatchOtherTouches()
        })
      }
      target.addEventListener('touchend', end)
      target.addEventListener('touchcancel', end)
    },
    onOtherTouch(event) {
      if (this.touch && event.touches.length > 1) this.cancelGesture()
    },
    /** Drops the gesture in progress without doing anything; the row slides back. */
    cancelGesture() {
      this.unwatchOtherTouches()
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      this.touch = null
      this.close()
    },
    close() {
      this.animate()
      this.offset = 0
    },
    reset() {
      this.unwatchOtherTouches()
      clearTimeout(this.pressTimer)
      this.pressTimer = null
      this.touch = null
      this.sliding = false
      this.offset = 0
    },
    onContextMenu(event) {
      if (this.selectMode) return
      // A right-click on the title keeps the browser's link menu; a touch long press always opens the sheet.
      if (event.pointerType !== 'touch' && event.target?.closest?.('a')) return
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
