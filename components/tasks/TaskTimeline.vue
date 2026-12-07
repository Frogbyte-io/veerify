<template>
  <div class="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start" data-testid="task-timeline">
    <Card class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-2 border-b p-3">
        <div class="flex items-center rounded-md border p-0.5">
          <Button
            v-for="option in scales"
            :key="option.value"
            size="sm"
            :variant="scale === option.value ? 'secondary' : 'ghost'"
            :aria-pressed="scale === option.value"
            :data-testid="`task-timeline-scale-${option.value}`"
            @click="$emit('update:scale', option.value)"
          >
            {{ option.label }}
          </Button>
        </div>
        <div class="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            class="h-8 w-8"
            aria-label="Earlier"
            data-testid="task-timeline-prev"
            @click="shift(-1)"
          >
            <Icon name="lucide:chevron-left" class="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" data-testid="task-timeline-today" @click="goToday">Today</Button>
          <Button
            variant="ghost"
            size="icon"
            class="h-8 w-8"
            aria-label="Later"
            data-testid="task-timeline-next"
            @click="shift(1)"
          >
            <Icon name="lucide:chevron-right" class="h-4 w-4" />
          </Button>
        </div>
        <span class="text-sm font-medium" data-testid="task-timeline-range">{{ heading }}</span>
        <select
          v-if="laneOptions.length"
          :value="lanes"
          :class="selectClass"
          class="ml-auto"
          aria-label="Group rows by"
          data-testid="task-timeline-lanes"
          @change="$emit('update:lanes', $event.target.value)"
        >
          <option v-for="option in laneOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </div>

      <div class="overflow-x-auto">
        <div
          ref="canvas"
          class="relative select-none"
          :style="{ width: `${labelWidth + range.days.length * dayWidth}px` }"
          data-testid="task-timeline-grid"
        >
          <div class="sticky top-0 z-20 flex border-b bg-card text-xs text-muted-foreground">
            <div class="sticky left-0 z-30 shrink-0 bg-card px-3 py-2" :style="{ width: `${labelWidth}px` }">Task</div>
            <div
              v-for="day in headerDays"
              :key="day.date"
              :class="[
                'shrink-0 border-l py-2 text-center',
                day.weekend ? 'bg-muted/40' : '',
                day.date === today ? 'font-semibold text-primary' : '',
              ]"
              :style="{ width: `${dayWidth}px` }"
              :title="day.date"
              :data-testid="`task-timeline-day-${day.date}`"
            >
              <span v-if="scale === 'week'" class="block">{{ day.weekday }}</span>
              <span>{{ day.label }}</span>
            </div>
          </div>

          <div
            v-if="todayOffset !== null"
            class="pointer-events-none absolute bottom-0 top-0 z-10 w-px bg-primary/60"
            :style="{ left: `${todayOffset}px` }"
          />
          <div
            v-if="dropDay"
            class="pointer-events-none absolute bottom-0 top-0 z-10 bg-primary/15"
            :style="{ left: `${labelWidth + dropDayIndex * dayWidth}px`, width: `${dayWidth}px` }"
            data-testid="task-timeline-drop-target"
          />

          <template v-for="lane in laneRows" :key="lane.id">
            <div
              class="sticky left-0 flex w-full items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs font-semibold"
              :data-testid="`task-timeline-lane-${lane.id}`"
            >
              {{ lane.label }}
              <Badge variant="secondary" class="font-mono">{{ lane.rows.length }}</Badge>
            </div>
            <div v-for="row in lane.rows" :key="`${lane.id}:${row.task.id}`" class="flex h-9 border-b">
              <div
                class="sticky left-0 z-10 flex shrink-0 items-center gap-2 overflow-hidden bg-card px-3 text-xs"
                :style="{ width: `${labelWidth}px` }"
              >
                <span class="shrink-0 font-mono text-muted-foreground">{{ row.task.key }}</span>
                <NuxtLink :to="taskLink(row.task)" class="truncate hover:underline" draggable="false">
                  {{ row.task.title }}
                </NuxtLink>
              </div>
              <div class="relative shrink-0" :style="trackStyle">
                <div
                  :class="[
                    'absolute top-1 flex h-7 cursor-grab items-center rounded-md border border-primary/40 bg-primary/20 text-xs active:cursor-grabbing',
                    row.span.clippedStart ? 'rounded-l-none border-l-0' : '',
                    row.span.clippedEnd ? 'rounded-r-none border-r-0' : '',
                    drag && drag.task.id === row.task.id && drag.moved ? 'ring-2 ring-primary' : '',
                  ]"
                  :style="{
                    left: `${row.span.offset * dayWidth + 2}px`,
                    width: `${row.span.length * dayWidth - 4}px`,
                    touchAction: 'none',
                  }"
                  :title="barTitle(row.task)"
                  :data-testid="`task-timeline-bar-${row.task.key}`"
                  :data-start="row.task.startDate || ''"
                  :data-due="row.task.dueDate || ''"
                  @pointerdown="startDrag($event, row.task, 'move')"
                >
                  <span
                    v-if="!row.span.clippedStart"
                    class="absolute bottom-0 left-0 top-0 w-2 cursor-ew-resize rounded-l-md hover:bg-primary/40"
                    :data-testid="`task-timeline-bar-${row.task.key}-start`"
                    @pointerdown.stop="startDrag($event, row.task, 'start')"
                  />
                  <span class="truncate px-2.5">{{ row.task.title }}</span>
                  <span
                    v-if="!row.span.clippedEnd"
                    class="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize rounded-r-md hover:bg-primary/40"
                    :data-testid="`task-timeline-bar-${row.task.key}-end`"
                    @pointerdown.stop="startDrag($event, row.task, 'end')"
                  />
                </div>
              </div>
            </div>
          </template>
          <div
            v-if="!laneRows.length"
            class="flex h-32 items-center px-3 text-sm text-muted-foreground"
            data-testid="task-timeline-empty"
          >
            No tasks scheduled in this range. Drag one from Unscheduled onto a day.
          </div>
        </div>
      </div>
      <p
        v-if="outsideCount"
        class="border-t px-3 py-2 text-xs text-muted-foreground"
        data-testid="task-timeline-outside"
      >
        {{ outsideCount }} scheduled {{ outsideCount === 1 ? 'task is' : 'tasks are' }} outside this range.
      </p>
    </Card>

    <Card class="w-full shrink-0 lg:w-72" data-testid="task-timeline-unscheduled">
      <div class="border-b p-3">
        <h3 class="text-sm font-semibold">Unscheduled ({{ undated.length }})</h3>
        <p class="text-xs text-muted-foreground">Drag a task onto a day to schedule it.</p>
      </div>
      <ul class="max-h-[480px] overflow-y-auto p-2">
        <li v-if="!undated.length" class="px-2 py-3 text-xs text-muted-foreground">Every task has a date.</li>
        <li
          v-for="task in undated"
          :key="task.id"
          :class="[
            'flex cursor-grab select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted active:cursor-grabbing',
            drag && drag.task.id === task.id && drag.moved ? 'bg-primary/10 ring-1 ring-primary' : '',
          ]"
          :style="{ touchAction: 'none' }"
          :data-testid="`task-timeline-unscheduled-${task.key}`"
          @pointerdown="startDrag($event, task, 'drop')"
        >
          <span class="shrink-0 font-mono text-muted-foreground">{{ task.key }}</span>
          <span class="truncate">{{ task.title }}</span>
        </li>
      </ul>
    </Card>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { formatCalendarDate } from '~/lib/task-activity'
import {
  barSpan,
  dayDelta,
  dayFromOffset,
  dayParts,
  diffDays,
  dragDates,
  dropDates,
  groupTimeline,
  rangeLabel,
  shiftAnchor,
  taskSpan,
  timelineRange,
  TIMELINE_DAY_WIDTH,
  todayInZone,
} from '~/lib/task-timeline'

const SELECT_CLASS =
  'h-8 rounded-md border border-input bg-background px-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Pixels a press may move before it counts as a drag rather than a click. */
const DRAG_THRESHOLD = 4

/**
 * Timeline layout: dated tasks as bars on a week or month scale, in lanes, with the undated ones beside it.
 * Dragging a bar moves it, dragging an edge changes that date, dropping an undated task on a day schedules it
 * there. The host saves dates through `save(task, { startDate, dueDate })` (a promise that resolves once its list
 * holds the saved task); until then the bar keeps its new place. `resetKey` changes when the page shows other
 * tasks (another project): answers for the old ones are then ignored.
 */
export default {
  name: 'TaskTimeline',
  props: {
    tasks: { type: Array, required: true },
    scale: { type: String, default: 'week' },
    lanes: { type: String, default: 'none' },
    /** `{ value, label }` choices for `lanes`; none hides the picker. */
    laneOptions: { type: Array, default: () => [] },
    /** Projects for project lanes, in order. */
    projects: { type: Array, default: () => [] },
    save: { type: Function, required: true },
    taskLink: { type: Function, required: true },
    resetKey: { type: String, default: '' },
  },
  emits: ['update:scale', 'update:lanes'],
  data() {
    const today = todayInZone()
    return {
      today,
      anchor: today,
      // { task, mode: 'move' | 'start' | 'end' | 'drop', x0, y0, moved, delta, day }
      drag: null,
      // Dates written but not yet confirmed, by task id.
      overrides: {},
      // Tasks with a date save in flight; they can't be dragged until it settles.
      saving: {},
      writes: 0,
      epoch: 0,
      labelWidth: 220,
      selectClass: SELECT_CLASS,
      scales: [
        { value: 'week', label: 'Week' },
        { value: 'month', label: 'Month' },
      ],
    }
  },
  computed: {
    dayWidth() {
      return TIMELINE_DAY_WIDTH[this.scale] || TIMELINE_DAY_WIDTH.week
    },
    range() {
      return timelineRange(this.scale === 'month' ? 'month' : 'week', this.anchor)
    },
    heading() {
      return rangeLabel(this.range, this.anchor)
    },
    headerDays() {
      return this.range.days.map((date) => {
        const parts = dayParts(date)
        return {
          date,
          weekday: parts.weekday,
          weekend: parts.weekday === 'Sat' || parts.weekday === 'Sun',
          label: parts.day === 1 && this.scale === 'month' ? `${parts.day} ${parts.month}` : String(parts.day),
        }
      })
    },
    trackStyle() {
      const width = this.dayWidth
      return {
        width: `${this.range.days.length * width}px`,
        backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent ${width - 1}px, var(--border) ${width - 1}px, var(--border) ${width}px)`,
      }
    },
    /** Tasks as shown: saved dates, then unconfirmed writes, then the drag in progress. */
    shown() {
      return this.tasks.map((task) => {
        const override = this.overrides[task.id]
        let shown = override ? { ...task, startDate: override.startDate, dueDate: override.dueDate } : task
        const drag = this.drag
        if (drag && drag.moved && drag.task.id === task.id && drag.mode !== 'drop' && drag.delta) {
          shown = { ...shown, ...dragDates(drag.task, drag.delta, drag.mode) }
        }
        return shown
      })
    },
    dated() {
      return this.shown.filter((task) => taskSpan(task))
    },
    undated() {
      return this.shown.filter((task) => !taskSpan(task)).sort((a, b) => a.key.localeCompare(b.key))
    },
    laneRows() {
      const inRange = this.dated.filter((task) => barSpan(task, this.range))
      return groupTimeline(inRange, this.lanes, this.projects).map((lane) => ({
        id: lane.id,
        label: lane.label,
        rows: lane.tasks.map((task) => ({ task, span: barSpan(task, this.range) })),
      }))
    },
    outsideCount() {
      return this.dated.filter((task) => !barSpan(task, this.range)).length
    },
    todayOffset() {
      const index = diffDays(this.range.start, this.today)
      if (index < 0 || index >= this.range.days.length) return null
      return this.labelWidth + index * this.dayWidth + this.dayWidth / 2
    },
    dropDay() {
      return this.drag && this.drag.mode === 'drop' && this.drag.moved ? this.drag.day : null
    },
    dropDayIndex() {
      return this.dropDay ? diffDays(this.range.start, this.dropDay) : 0
    },
  },
  watch: {
    resetKey() {
      this.epoch++
      this.overrides = {}
      this.saving = {}
      this.endDrag()
    },
  },
  beforeUnmount() {
    this.epoch++
    this.endDrag()
  },
  methods: {
    shift(direction) {
      this.anchor = shiftAnchor(this.scale === 'month' ? 'month' : 'week', this.anchor, direction)
    },

    goToday() {
      this.today = todayInZone()
      this.anchor = this.today
    },

    barTitle(task) {
      const start = formatCalendarDate(task.startDate)
      const due = formatCalendarDate(task.dueDate)
      if (start && due) return `${task.key}: ${start} – ${due}`
      return `${task.key}: ${start ? `starts ${start}` : `due ${due}`}`
    },

    /** The day under the pointer, or null outside the grid. */
    dayAt(event) {
      const canvas = this.$refs.canvas
      if (!canvas) return null
      const rect = canvas.getBoundingClientRect()
      if (event.clientY < rect.top || event.clientY > rect.bottom) return null
      // The Task column is sticky: over it, the days behind it are hidden.
      const visible = (canvas.parentElement || canvas).getBoundingClientRect()
      if (event.clientX < visible.left + this.labelWidth || event.clientX >= visible.right) return null
      const x = event.clientX - rect.left - this.labelWidth
      if (x < 0) return null
      return this.range.days[dayFromOffset(x, this.dayWidth)] ?? null
    },

    startDrag(event, task, mode) {
      if (event.button !== 0 || this.drag || this.saving[task.id]) return
      // No text selection or native drag while the pointer is down.
      event.preventDefault()
      this.drag = { task, mode, x0: event.clientX, y0: event.clientY, moved: false, delta: 0, day: null }
      window.addEventListener('pointermove', this.onPointerMove)
      window.addEventListener('pointerup', this.onPointerUp)
      window.addEventListener('pointercancel', this.endDrag)
    },

    onPointerMove(event) {
      const drag = this.drag
      if (!drag) return
      const dx = event.clientX - drag.x0
      const dy = event.clientY - drag.y0
      if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
      drag.moved = true
      if (drag.mode === 'drop') drag.day = this.dayAt(event)
      else drag.delta = dayDelta(dx, this.dayWidth)
    },

    onPointerUp(event) {
      const drag = this.drag
      this.endDrag()
      if (!drag) return
      if (!drag.moved) {
        navigateTo(this.taskLink(drag.task))
        return
      }
      if (drag.mode === 'drop') {
        const day = this.dayAt(event)
        if (day) this.commit(drag.task, dropDates(day))
        return
      }
      const delta = dayDelta(event.clientX - drag.x0, this.dayWidth)
      const dates = dragDates(drag.task, delta, drag.mode)
      if (dates.startDate !== drag.task.startDate || dates.dueDate !== drag.task.dueDate) {
        // Resizing a task with both dates sends only the edge that moved, so a concurrent change to the other stays.
        const both = drag.task.startDate && drag.task.dueDate
        let patch = dates
        if (both && drag.mode === 'start') patch = { startDate: dates.startDate }
        if (both && drag.mode === 'end') patch = { dueDate: dates.dueDate }
        this.commit(drag.task, dates, patch)
      }
    },

    endDrag() {
      this.drag = null
      window.removeEventListener('pointermove', this.onPointerMove)
      window.removeEventListener('pointerup', this.onPointerUp)
      window.removeEventListener('pointercancel', this.endDrag)
    },

    /** Shows `dates` at once and saves them; the bar goes back with a toast when the save fails. */
    async commit(task, dates, patch = dates) {
      const epoch = this.epoch
      // A later write of the same task replaces this one; only the latest clears the override.
      const write = ++this.writes
      this.overrides = { ...this.overrides, [task.id]: { ...dates, write } }
      this.saving = { ...this.saving, [task.id]: true }
      try {
        await this.save(task, patch)
      } catch (err) {
        if (epoch === this.epoch) toast.error(apiErrorMessage(err, 'Could not change the dates'))
      } finally {
        if (epoch === this.epoch) {
          this.saving = Object.fromEntries(Object.entries(this.saving).filter(([id]) => id !== task.id))
        }
        if (epoch === this.epoch && this.overrides[task.id]?.write === write) {
          this.overrides = Object.fromEntries(Object.entries(this.overrides).filter(([id]) => id !== task.id))
        }
      }
    },
  },
}
</script>
