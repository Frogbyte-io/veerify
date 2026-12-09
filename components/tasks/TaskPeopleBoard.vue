<template>
  <div data-testid="task-people-board" class="snap-x snap-mandatory overflow-x-auto pb-4 sm:snap-none">
    <div class="flex min-w-max gap-4">
      <div
        v-for="column in columnList"
        :key="column.id"
        :data-testid="`task-people-column-${column.id}`"
        class="flex w-[85vw] max-w-[300px] shrink-0 snap-start flex-col rounded-xl bg-muted/50 sm:w-[280px]"
      >
        <div class="flex items-center gap-2 px-3 pb-1 pt-3">
          <TaskAssignees v-if="column.person" :assignees="[column.person]" />
          <Icon v-else name="lucide:user-round-x" class="h-4 w-4 text-muted-foreground" />
          <h3 class="truncate text-sm font-semibold">{{ column.name }}</h3>
          <span class="text-sm tabular-nums text-muted-foreground">{{ columns[column.id]?.length ?? 0 }}</span>
        </div>
        <div class="relative flex-1">
          <VueDraggable
            v-model="columns[column.id]"
            :group="{ name: 'people-tasks', pull: true, put: true }"
            :sort="false"
            :animation="150"
            :delay="dragDelay"
            :delay-on-touch-only="true"
            :disabled="disabled || selectMode"
            ghost-class="opacity-40"
            :chosen-class="chosenClass"
            class="min-h-[320px] space-y-2 p-2"
            :data-person="column.id"
            @start="onDragStart"
            @end="onDragEnd"
            @add="onAdd(column.id, $event)"
          >
            <TaskCard
              v-for="task in columns[column.id]"
              :key="`${column.id}:${task.id}`"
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
                <span class="max-w-[8rem] truncate">{{ projectLabel(task) }}</span>
              </template>
            </TaskCard>
          </VueDraggable>
          <div
            v-if="!columns[column.id]?.length"
            class="pointer-events-none absolute inset-0 flex items-start justify-center p-3"
          >
            <div
              class="flex h-24 w-full items-center justify-center rounded-lg border-2 border-dashed text-sm text-muted-foreground"
            >
              Drop here to assign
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
import { projectLabelAmong } from '~/lib/tasks-view'

/** The Unassigned column's id. */
const UNASSIGNED = 'none'

/**
 * The People board (Stage 11C): one column per person (you first) plus Unassigned. A task with several assignees
 * shows under each of them; a personal task under you. Dropping a card on another column reassigns it: emits
 * `assign(task, fromUserId | 'none', toUserId | 'none')`; the page writes it (a personal task asks for a project
 * first). Cards keep their order by the list's sort; a column never reorders.
 */
export default {
  name: 'TaskPeopleBoard',
  components: { VueDraggable },
  props: {
    tasks: { type: Array, required: true },
    /** `{ id, name, image }` of the people who can be assigned (the list's `people`). */
    people: { type: Array, default: () => [] },
    meId: { type: String, default: '' },
    projects: { type: Array, default: () => [] },
    taskLink: { type: Function, required: true },
    selectMode: { type: Boolean, default: false },
    selectedIds: { type: Array, default: () => [] },
    disabled: { type: Boolean, default: false },
  },
  emits: ['assign', 'toggle-done', 'select', 'actions'],
  data() {
    return {
      columns: {},
      dragging: false,
      dragDelay: BOARD_TOUCH_DRAG_DELAY_MS,
      chosenClass: TASK_CARD_CHOSEN_CLASS,
    }
  },
  computed: {
    /** Unassigned, you, then everyone else by name; someone assigned but not in `people` still gets a column. */
    columnList() {
      const people = new Map(this.people.map((person) => [person.id, person]))
      for (const task of this.tasks) {
        for (const person of task.assignees || []) if (!people.has(person.id)) people.set(person.id, person)
      }
      const others = [...people.values()]
        .filter((person) => person.id !== this.meId)
        .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
      const me = people.get(this.meId) || (this.meId ? { id: this.meId, name: 'Me', image: null } : null)
      return [
        { id: UNASSIGNED, name: 'Unassigned', person: null },
        ...(me ? [{ id: me.id, name: me.name ? `${me.name} (you)` : 'You', person: me }] : []),
        ...others.map((person) => ({ id: person.id, name: person.name || 'Someone', person })),
      ]
    },
  },
  watch: {
    tasks: {
      handler() {
        if (!this.dragging) this.layout()
      },
      immediate: true,
    },
    people() {
      if (!this.dragging) this.layout()
    },
    meId() {
      if (!this.dragging) this.layout()
    },
  },
  methods: {
    layout() {
      const columns = Object.fromEntries(this.columnList.map((column) => [column.id, []]))
      for (const task of this.tasks) {
        const ids = !task.projectId
          ? [this.meId || UNASSIGNED]
          : task.assignees?.length
            ? task.assignees.map((person) => person.id)
            : [UNASSIGNED]
        for (const id of ids) (columns[id] ||= []).push({ ...task })
      }
      this.columns = columns
    },
    projectLabel(task) {
      if (!task.projectId) return 'Personal'
      const project = this.projects.find((item) => item.id === task.projectId)
      return project ? projectLabelAmong(project, this.projects) : ''
    },
    openTask(task) {
      navigateTo(this.taskLink(task))
    },
    onDragStart() {
      this.dragging = true
      window.dispatchEvent(new Event(TASK_DRAG_START))
    },
    onDragEnd() {
      this.dragging = false
      // What is shown comes from the page's tasks (a write in flight shows there optimistically).
      this.layout()
    },
    onAdd(to, event) {
      const from = event?.from?.dataset?.person
      const task = this.columns[to]?.[event.newIndex]
      if (!task || !from || from === to) return
      this.$emit('assign', task, from, to)
    },
  },
}
</script>
