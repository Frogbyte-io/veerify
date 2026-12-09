<template>
  <div
    class="sticky bottom-[calc(var(--mobile-tab-bar-offset,0px)+0.75rem)] z-30 mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border bg-background p-2 shadow-lg"
    role="toolbar"
    :aria-label="`${tasks.length} selected`"
    data-testid="task-bulk-bar"
  >
    <span class="px-2 text-sm font-medium" data-testid="task-bulk-count">{{ tasks.length }} selected</span>

    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button size="sm" variant="outline" :disabled="!tasks.length" data-testid="task-bulk-status">
          <Icon name="lucide:circle-dot" class="mr-2 h-4 w-4" />Status
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          v-for="option in statuses"
          :key="option.value"
          :data-testid="`task-bulk-status-${option.value}`"
          @select="$emit('update', { status: option.value })"
          >{{ option.label }}</DropdownMenuItem
        >
      </DropdownMenuContent>
    </DropdownMenu>

    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button size="sm" variant="outline" :disabled="!tasks.length" data-testid="task-bulk-priority">
          <Icon name="lucide:signal" class="mr-2 h-4 w-4" />Priority
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          v-for="option in priorities"
          :key="option.value"
          :data-testid="`task-bulk-priority-${option.value}`"
          @select="$emit('update', { priority: option.value })"
          >{{ option.label }}</DropdownMenuItem
        >
      </DropdownMenuContent>
    </DropdownMenu>

    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button size="sm" variant="outline" :disabled="!tasks.length" data-testid="task-bulk-due">
          <Icon name="lucide:calendar" class="mr-2 h-4 w-4" />Due
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          v-for="pick in duePicks()"
          :key="pick.label"
          :data-testid="`task-bulk-due-${pick.label.toLowerCase().replace(' ', '-')}`"
          @select="pickQuick(pick.label)"
          >{{ pick.label }}</DropdownMenuItem
        >
        <DropdownMenuItem data-testid="task-bulk-due-clear" @select="$emit('update', { dueDate: null })"
          >No due date</DropdownMenuItem
        >
        <DropdownMenuSeparator />
        <div class="px-2 py-1.5" @keydown.stop>
          <label class="text-xs text-muted-foreground" for="task-bulk-due-date">Pick a date</label>
          <input
            id="task-bulk-due-date"
            type="date"
            class="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
            data-testid="task-bulk-due-date"
            @change="pickDate($event.target.value)"
          />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>

    <DropdownMenu v-if="projectId" @update:open="(open) => open && loadPeople()">
      <DropdownMenuTrigger as-child>
        <Button size="sm" variant="outline" data-testid="task-bulk-assignee">
          <Icon name="lucide:user" class="mr-2 h-4 w-4" />Assignee
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" class="max-h-72 overflow-y-auto">
        <DropdownMenuItem data-testid="task-bulk-assignee-none" @select="$emit('update', { assigneeIds: [] })"
          >Unassigned</DropdownMenuItem
        >
        <DropdownMenuSeparator />
        <DropdownMenuItem v-if="peopleLoading || peopleFor !== projectId" disabled>Loading…</DropdownMenuItem>
        <DropdownMenuItem v-else-if="peopleError" @select.prevent="loadPeople(true)"
          >{{ peopleError }} Retry</DropdownMenuItem
        >
        <DropdownMenuItem
          v-for="person in shownPeople"
          v-else
          :key="person.userId"
          :data-testid="`task-bulk-assignee-${person.userId}`"
          @select="$emit('update', { assigneeIds: [person.userId] })"
          >{{ person.name || person.email }}</DropdownMenuItem
        >
      </DropdownMenuContent>
    </DropdownMenu>

    <Button size="sm" variant="outline" :disabled="!tasks.length" data-testid="task-bulk-move" @click="$emit('move')">
      <Icon name="lucide:arrow-right-left" class="mr-2 h-4 w-4" />Move
    </Button>

    <Button
      size="sm"
      variant="outline"
      class="text-destructive hover:text-destructive"
      :disabled="!tasks.length"
      data-testid="task-bulk-delete"
      @click="$emit('delete')"
    >
      <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />Delete
    </Button>

    <Button size="sm" variant="ghost" class="ml-auto" data-testid="task-bulk-clear" @click="$emit('clear')">
      <Icon name="lucide:x" class="mr-1 h-4 w-4" />Done selecting
    </Button>
  </div>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { dueQuickPicks, singleProjectId } from '~/lib/task-quick-actions'
import { todayInZone } from '~/lib/task-timeline'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'

/**
 * The bar shown while tasks are selected: status, priority, due date, assignee (only when every selected task is in
 * one project), move (to one destination, with a combined preview of what it drops) and delete, for all of them at once. It only emits; the page runs the change (with Undo).
 */
export default {
  name: 'TaskBulkBar',
  props: {
    tasks: { type: Array, required: true },
  },
  emits: ['update', 'delete', 'clear', 'move'],
  data() {
    return {
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      people: [],
      peopleFor: '',
      peopleRequest: 0,
      peopleLoading: false,
      peopleError: '',
    }
  },
  computed: {
    projectId() {
      return singleProjectId(this.tasks)
    },
    /** Only people of the project the selection is in now (an answer for an earlier selection is not shown). */
    shownPeople() {
      return this.peopleFor === this.projectId ? this.people : []
    },
  },
  methods: {
    /** Read when the menu renders, so a bar left open past midnight still offers the right dates. */
    duePicks() {
      return dueQuickPicks(todayInZone())
    },
    /** A quick pick is resolved against today when it is chosen (a menu left open past midnight still gets it right). */
    pickQuick(label) {
      const pick = this.duePicks().find((item) => item.label === label)
      if (pick) this.$emit('update', { dueDate: pick.value })
    },
    pickDate(value) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) this.$emit('update', { dueDate: value })
    },
    async loadPeople(force = false) {
      const projectId = this.projectId
      if (!projectId || (!force && this.peopleFor === projectId && !this.peopleError)) return
      const request = ++this.peopleRequest
      this.peopleFor = projectId
      this.people = []
      this.peopleLoading = true
      this.peopleError = ''
      // Only the latest request's answer counts (an older one for the same project may fail after it).
      const current = () => request === this.peopleRequest && this.peopleFor === projectId
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/assignees`)
        if (current()) this.people = response?.data || []
      } catch (err) {
        if (current()) this.peopleError = apiErrorMessage(err, 'Could not load people.')
      } finally {
        if (current()) this.peopleLoading = false
      }
    },
  },
}
</script>
