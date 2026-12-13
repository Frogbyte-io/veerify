<template>
  <li
    class="group relative overflow-hidden border-b last:border-0"
    :data-task-id="task.id"
    :data-testid="testid || `task-row-${task.key}`"
  >
    <!--
      Under the row while it is swiped: Done on the left, Assign on the right (Stage 11). It fills the row and turns
      from grey to its colour once letting go would commit; a shorter swipe springs back.
    -->
    <div
      v-if="offset !== 0"
      :class="[
        'absolute inset-0 flex items-center px-5 text-sm font-medium motion-safe:transition-colors motion-safe:duration-100',
        offset > 0 ? 'justify-start' : 'justify-end',
        !armed
          ? 'bg-muted text-muted-foreground'
          : offset > 0
            ? 'bg-success text-success-foreground'
            : 'bg-primary text-primary-foreground',
      ]"
      aria-hidden="true"
      data-testid="task-swipe-actions"
      :data-armed="armed ? 'true' : 'false'"
    >
      <span class="flex items-center gap-2 whitespace-nowrap">
        <Icon :name="offset > 0 ? 'lucide:check' : 'lucide:user-plus'" class="h-4 w-4 shrink-0" />
        {{ offset > 0 ? 'Done' : 'Assign' }}
      </span>
    </div>

    <!--
      A row like a mobile issues list, the same on every width: the status circle (also the Done checkbox), the title,
      then key · assignees · due · Ready / Blocked / Waiting · priority · project · labels, wrapping onto more lines when
      short of room. Done and Assign: see `actions`.
    -->
    <div
      class="relative flex cursor-default touch-pan-y items-start gap-2.5 px-4 py-2.5 text-sm [-webkit-touch-callout:none] focus-visible:outline-none"
      :class="[
        (selectMode && selected) || (!selectMode && current)
          ? 'bg-primary-soft'
          : 'bg-background hover:bg-muted focus-visible:bg-muted',
        current && !selectMode ? 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring' : '',
        sliding ? 'transition-transform duration-150 ease-out' : '',
      ]"
      :aria-current="current && !selectMode ? 'true' : undefined"
      :style="offset !== 0 ? { transform: `translateX(${offset}px)` } : undefined"
      tabindex="0"
      :data-task-id="task.id"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="cancelGesture"
      @contextmenu="onContextMenu"
      @click.capture="onClickCapture"
      @click="onRowClick"
      @dblclick="onRowDoubleClick"
      @keydown.enter.self="onRowEnter"
    >
      <Checkbox
        v-if="selectMode"
        class="mt-0.5"
        :model-value="selected"
        :aria-label="`Select ${task.key}`"
        :data-testid="`task-select-${task.key}`"
        @update:model-value="$emit('select', task)"
        @click.stop
      />
      <span v-if="quickDone" class="mt-px flex shrink-0">
        <TaskDoneCheck :task="task" @toggle="$emit('toggle-done', task)" />
      </span>
      <div class="min-w-0 flex-1">
        <!-- A plain link: the row handles plain clicks (select); ⌘/Ctrl/middle click still open a new tab. -->
        <a
          :href="titleHref"
          draggable="false"
          data-row-title="true"
          class="line-clamp-2 font-semibold leading-snug"
          :class="{ 'text-muted-foreground line-through decoration-border': task.status === 'done' }"
          :data-testid="`${linkTestid || 'task-row-link'}-${task.key}`"
          @keydown.enter.exact.prevent="onRowEnter"
          >{{ task.title }}</a
        >
        <!--
          The meta line wraps onto a second line when it runs out of room (phones, the docked pane), so no item is cut
          off or drawn over another; long items (project, assignees, chips, labels) truncate within their own width.
        -->
        <div
          class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
          :data-testid="`task-row-meta-${task.key}`"
        >
          <span class="shrink-0 font-mono">{{ task.key }}</span>
          <!-- Who it is assigned to, on the left with the rest (#230). -->
          <span
            v-if="task.assignees?.length"
            class="-my-px inline-flex h-[18px] min-w-0 max-w-[11rem] shrink-0 items-center gap-1 rounded-full bg-muted pr-2 pl-0.5 text-foreground/80"
            :data-testid="`task-row-assignees-${task.key}`"
          >
            <TaskAssignees :assignees="task.assignees" small />
            <span class="truncate">{{ assigneeText }}</span>
          </span>
          <span
            v-else-if="task.projectId"
            class="-my-px inline-flex h-[18px] shrink-0 items-center rounded-full border border-dashed px-2"
            :data-testid="`task-row-unassigned-${task.key}`"
            >Unassigned</span
          >
          <TaskDueDate :date="task.dueDate" :status="task.status" prefix class="shrink-0" />
          <TaskStateChips :task="task" compact-ready />
          <TaskMeta v-if="task.priority !== 'none'" :priority="task.priority" only="priority" labels class="shrink-0" />
          <TaskChecklistChip :summary="task.checklist" />
          <!--
            The project goes after what matters more, so it is the first to wrap. On phones it truncates instead (a
            zero basis: it takes the room left on the line, at least 3rem, and wraps only when even that is missing),
            so a short row stays one line.
          -->
          <span
            v-if="secondary"
            class="min-w-0 max-w-[12rem] truncate max-sm:min-w-[3rem] max-sm:max-w-fit max-sm:grow max-sm:basis-0"
            :title="secondary"
            :data-testid="`task-row-secondary-${task.key}`"
            >{{ secondary }}</span
          >
          <TaskLabelChip v-for="label in phoneLabels" :key="label.id" :label="label" class="max-w-[10rem] shrink-0" />
          <span v-if="moreLabels" class="shrink-0">+{{ moreLabels }}</span>
          <!-- Phones reach the issue from the task's own menu; wider screens link it here. -->
          <a
            v-if="githubRef"
            :href="task.github.url"
            target="_blank"
            rel="noopener"
            class="hidden shrink-0 items-center gap-1 hover:text-foreground hover:underline sm:inline-flex"
            :title="`${task.github.repoFullName}#${task.github.number} on GitHub`"
            :data-testid="`task-github-link-${task.key}`"
            @click.stop
          >
            <Icon name="lucide:github" class="h-3.5 w-3.5" />{{ githubRef }}
          </a>
        </div>
      </div>
      <div class="relative flex shrink-0 items-center gap-1 self-center">
        <!--
          Desktop actions (#230): Done and Assign stay visible while no pane shows the task (`actions="always"`); with
          the docked pane they live there, and only ⋯ shows on hover. Focusable from the keyboard either way.
        -->
        <div
          class="hidden items-center gap-1 sm:flex"
          :class="
            actions === 'always'
              ? ''
              : 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'
          "
        >
          <template v-if="actions === 'always'">
            <Button
              variant="outline"
              size="sm"
              class="h-7 px-2 text-xs"
              :data-testid="`task-hover-done-${task.key}`"
              @click.stop.prevent="$emit(task.status === 'done' ? 'toggle-done' : 'done', task)"
            >
              <Icon :name="task.status === 'done' ? 'lucide:rotate-ccw' : 'lucide:check'" class="mr-1 h-3.5 w-3.5" />
              {{ task.status === 'done' ? 'Reopen' : 'Done' }}
            </Button>
            <Button
              v-if="canAssign"
              variant="outline"
              size="sm"
              class="h-7 px-2 text-xs"
              :aria-label="`Assign ${task.key}`"
              :data-testid="`task-assign-${task.key}`"
              @click.stop.prevent="$emit('assign', task)"
            >
              <Icon name="lucide:user-plus" class="mr-1 h-3.5 w-3.5" />Assign
            </Button>
          </template>
          <Button
            variant="ghost"
            size="icon"
            class="h-7 w-7 text-muted-foreground"
            :aria-label="`Actions for ${task.key}`"
            :data-testid="`task-actions-${task.key}`"
            @click.stop.prevent="$emit('actions', task)"
          >
            <Icon name="lucide:ellipsis" class="h-4 w-4" />
          </Button>
        </div>
        <!-- Phones reach the actions through a long press; this stays for keyboards and screen readers. -->
        <Button
          variant="ghost"
          size="icon"
          class="sr-only focus:not-sr-only sm:hidden"
          :aria-label="`Actions for ${task.key} (phone)`"
          @click.stop.prevent="$emit('actions', task)"
        >
          <Icon name="lucide:ellipsis" class="h-4 w-4" />
        </Button>
      </div>
    </div>
  </li>
</template>

<script>
import {
  LONG_PRESS_MS,
  longPressMoved,
  prefersReducedMotion,
  swipeAxis,
  swipeCommitDistance,
  swipeOffset,
  swipeOutcome,
} from '~/lib/task-gestures'
import { shortAge } from '~/lib/tasks-view'

/**
 * One task row of a list. Touch only: swipe right marks it done (a Done task stays Done) and swipe left asks to assign
 * it, each once past min(120 px, 35 %); a shorter swipe springs back. A long press (or "…", or a right-click) asks for
 * the action sheet. A swipe locks to one axis after 10 px, so vertical scrolling is never taken over. The checkbox and the "…"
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
    /** The task the pane shows (#230): highlighted. */
    current: { type: Boolean, default: false },
    /** Done and Assign on wider screens: `always` visible (no pane shows the task), or only ⋯ on hover (`hover`). */
    actions: { type: String, default: 'always' },
  },
  emits: ['toggle-done', 'done', 'select', 'actions', 'assign', 'open', 'open-full'],
  data() {
    return {
      offset: 0,
      // The row's width when the swipe started (read once, not on every move).
      rowWidth: 0,
      sliding: false,
      touch: null,
      pressTimer: null,
      // A long press opened the sheet: the click that follows the touch must not open the task.
      swallowClick: false,
      actionsAt: 0,
    }
  },
  computed: {
    /** Letting go now would commit the swipe. */
    armed() {
      return Math.abs(this.offset) >= swipeCommitDistance(this.rowWidth)
    },
    /** `repo#123` of a linked issue (Stage 11: always visible, opens the issue); null without one or while creating it. */
    githubRef() {
      const github = this.task.github
      if (!github?.number || !github.url) return null
      return `${github.repoFullName.split('/').pop()}#${github.number}`
    },
    titleHref() {
      return this.$router.resolve(this.to).href
    },
    /** The first assignee's name, and how many more. */
    assigneeText() {
      const people = this.task.assignees || []
      if (!people.length) return ''
      const first = people[0].name || ''
      return people.length > 1 ? `${first} +${people.length - 1}` : first
    },
    /** Personal tasks have no assignees; their Assign is the move-and-assign flow (Stage 11C). */
    canAssign() {
      return Boolean(this.task.projectId)
    },
    age() {
      return shortAge(this.task.updatedAt)
    },
    // Label-grouped lists show every label; elsewhere two and a count.
    phoneLabels() {
      return this.showLabels ? this.task.labels || [] : (this.task.labels || []).slice(0, 2)
    },
    moreLabels() {
      return this.showLabels ? 0 : Math.max(0, (this.task.labels || []).length - 2)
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
      this.rowWidth = 0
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
      if (!this.rowWidth) this.rowWidth = this.width()
      this.offset = swipeOffset(this.touch.start + dx, this.rowWidth)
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
      if (this.swallowClick) {
        // The sheet opened under the finger: the click the browser makes from this touch would land on it.
        if (event?.cancelable) event.preventDefault()
        setTimeout(() => (this.swallowClick = false), 400)
      }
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
      const outcome = swipeOutcome(this.offset, this.rowWidth || this.width())
      this.animate()
      this.offset = 0
      // Always Done (a Done task stays Done); reopening is the checkbox's job.
      if (outcome === 'done') this.$emit('done', this.task)
      // Assign opens the people only (the long-press sheet keeps everything else, Delete included).
      else if (outcome === 'assign') this.$emit('assign', this.task)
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
    /**
     * A click anywhere on the row (#230) selects the task: the title link and its modified clicks (⌘, Ctrl, Shift,
     * middle button) keep working as links, and the row's own buttons and links do their own thing.
     */
    onRowClick(event) {
      if (this.selectMode) {
        this.$emit('select', this.task)
        return
      }
      const target = event.target
      const link = target?.closest?.('a')
      const titleLink = link && link.dataset?.rowTitle === 'true'
      if (link && !titleLink) return
      if (
        !titleLink &&
        target?.closest?.('button, input, select, textarea, label, [role="menuitem"], [role="checkbox"]')
      ) {
        return
      }
      if (titleLink && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)) return
      event.preventDefault()
      this.$emit('open', this.task)
    },
    onRowDoubleClick(event) {
      if (this.selectMode) return
      if (event.target?.closest?.('button, input, select, textarea, [role="checkbox"]')) return
      // Links other than the title (GitHub) keep their own behaviour.
      const link = event.target?.closest?.('a')
      if (link && link.dataset?.rowTitle !== 'true') return
      // The double-click's text selection is not what the person wanted.
      window.getSelection?.()?.removeAllRanges?.()
      this.$emit('open-full', this.task)
    },
    onRowEnter() {
      if (this.selectMode) this.$emit('select', this.task)
      else this.$emit('open-full', this.task)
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
