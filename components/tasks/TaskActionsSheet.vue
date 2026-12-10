<template>
  <Sheet :open="Boolean(task)" @update:open="(value) => !value && $emit('close')">
    <SheetContent
      side="bottom"
      class="mx-auto max-h-[85svh] w-full max-w-lg overflow-y-auto rounded-t-xl pb-[env(safe-area-inset-bottom)]"
    >
      <div v-if="task" class="space-y-4 p-4" data-testid="task-actions-sheet">
        <SheetHeader class="p-0 text-left">
          <SheetTitle class="truncate pr-6">
            <span v-if="assignOnly">Assign </span>
            <span class="font-mono text-sm text-muted-foreground">{{ task.key }}</span>
            {{ task.title }}
          </SheetTitle>
          <SheetDescription>{{ projectLabel }}</SheetDescription>
        </SheetHeader>

        <section v-if="!assignOnly" class="space-y-2">
          <h3 class="text-xs font-medium text-muted-foreground">Status</h3>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="option in statuses"
              :key="option.value"
              size="sm"
              :variant="task.status === option.value ? 'secondary' : 'outline'"
              :aria-pressed="task.status === option.value"
              :data-testid="`task-actions-status-${option.value}`"
              @click="change({ status: option.value })"
              >{{ option.label }}</Button
            >
          </div>
        </section>

        <section v-if="!assignOnly" class="space-y-2">
          <h3 class="text-xs font-medium text-muted-foreground">Priority</h3>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="option in priorities"
              :key="option.value"
              size="sm"
              :variant="task.priority === option.value ? 'secondary' : 'outline'"
              :aria-pressed="task.priority === option.value"
              :data-testid="`task-actions-priority-${option.value}`"
              @click="change({ priority: option.value })"
              >{{ option.label }}</Button
            >
          </div>
        </section>

        <section v-if="!assignOnly" class="space-y-2">
          <h3 class="text-xs font-medium text-muted-foreground">Due date</h3>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button
              v-for="pick in duePicks()"
              :key="pick.label"
              size="sm"
              :variant="task.dueDate === pick.value ? 'secondary' : 'outline'"
              :data-testid="`task-actions-due-${pick.label.toLowerCase().replace(' ', '-')}`"
              @click="pickQuick(pick.label)"
              >{{ pick.label }}</Button
            >
            <input
              type="date"
              :value="task.dueDate || ''"
              aria-label="Pick a due date"
              class="h-8 rounded-md border border-input bg-background px-2 text-sm"
              data-testid="task-actions-due-date"
              @change="pickDate($event.target.value)"
            />
            <Button
              v-if="task.dueDate"
              size="sm"
              variant="ghost"
              data-testid="task-actions-due-clear"
              @click="change({ dueDate: null })"
              >Clear</Button
            >
          </div>
        </section>

        <section v-if="task.projectId" class="space-y-2">
          <h3 v-if="!assignOnly" class="text-xs font-medium text-muted-foreground">Assignees</h3>
          <div v-if="peopleLoading" class="flex gap-1.5">
            <Skeleton v-for="n in 3" :key="n" class="h-7 w-20 rounded-full" />
          </div>
          <p v-else-if="peopleError" class="text-sm text-destructive">
            {{ peopleError }}
            <button type="button" class="underline" @click="loadPeople(true)">Retry</button>
          </p>
          <div v-else class="flex flex-wrap gap-1.5">
            <button
              v-for="person in people"
              :key="person.userId"
              type="button"
              :aria-pressed="assigned.includes(person.userId)"
              :class="[
                'rounded-full border px-2.5 py-1 text-xs transition-colors',
                assigned.includes(person.userId)
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              ]"
              :data-testid="`task-actions-assignee-${person.userId}`"
              @click="toggleAssignee(person.userId)"
            >
              {{ person.name || person.email }}
            </button>
          </div>
        </section>

        <section v-if="moveTargets.length && (!assignOnly || !task.projectId)" class="space-y-2">
          <h3 class="text-xs font-medium text-muted-foreground">Move</h3>
          <p v-if="assignOnly" class="text-sm text-muted-foreground" data-testid="task-actions-assign-personal">
            Personal tasks have no assignees. Move it to a project to assign it.
          </p>
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="target in moveTargets"
              :key="target.id"
              size="sm"
              variant="outline"
              :data-testid="`task-actions-move-${target.id}`"
              @click="$emit('transfer', target.id)"
            >
              <Icon name="lucide:arrow-right-left" class="mr-2 h-4 w-4" />{{ target.label }}
            </Button>
          </div>
        </section>

        <div class="flex items-center justify-between gap-2 border-t pt-4">
          <Button as-child variant="ghost" size="sm">
            <NuxtLink :to="to" data-testid="task-actions-open" @click="$emit('close')">Open task</NuxtLink>
          </Button>
          <Button
            v-if="assignOnly"
            variant="outline"
            size="sm"
            data-testid="task-actions-more"
            @click="expanded = true"
          >
            <Icon name="lucide:ellipsis" class="mr-2 h-4 w-4" />More actions
          </Button>
          <Button
            v-else
            variant="outline"
            size="sm"
            class="text-destructive hover:text-destructive"
            data-testid="task-actions-delete"
            @click="$emit('delete')"
          >
            <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />Delete
          </Button>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { taskCreateChoices } from '~/lib/task-create-target'
import { dueQuickPicks } from '~/lib/task-quick-actions'
import { todayInZone } from '~/lib/task-timeline'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_STATUSES, TASK_STATUS_LABELS } from '~/lib/tasks'

/**
 * Everything a row or card offers in one sheet: status, priority, due date (Today / Tomorrow / Next week / a date),
 * assignees (project tasks), moving between personal tasks and a project, and delete. Opened by a long press on
 * phones, and by "…" or a right-click elsewhere. A swipe left or Assign opens it with `focus="assign"`: only the
 * people (or, for a personal task, where to move it), with More actions for the rest. It only emits; the page applies
 * changes with Undo.
 */
export default {
  name: 'TaskActionsSheet',
  props: {
    /** The task the sheet is for; null closes it. */
    task: { type: Object, default: null },
    /** Projects a personal task may move to (`{ id, name, organizationName?, modules? }`). */
    projects: { type: Array, default: () => [] },
    /** Route of the task page. */
    to: { type: [String, Object], default: '' },
    /** `assign`: only the people (a swipe or Assign), with More actions for the rest; `all`: everything. */
    focus: { type: String, default: 'all' },
  },
  emits: ['close', 'update', 'delete', 'transfer'],
  data() {
    return {
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      people: [],
      peopleFor: '',
      peopleLoading: false,
      peopleError: '',
      // More actions was pressed in the assign-only sheet.
      expanded: false,
    }
  },
  computed: {
    assignOnly() {
      return this.focus === 'assign' && !this.expanded
    },
    assigned() {
      return (this.task?.assignees || []).map((person) => person.id)
    },
    projectLabel() {
      if (!this.task) return ''
      if (!this.task.projectId) return 'Personal task'
      return this.projects.find((project) => project.id === this.task.projectId)?.name || ''
    },
    /**
     * A personal task moves into a project; a project task to another project of its workspace (the page shows what
     * the move drops first) or to personal tasks.
     */
    moveTargets() {
      if (!this.task) return []
      const projects = taskCreateChoices(this.projects)
        .filter((choice) => choice.id !== this.task.projectId)
        .map((choice) => ({ id: choice.id, label: `Move to ${choice.label}` }))
      if (!this.task.projectId) return projects
      return [...projects, { id: 'personal', label: 'Move to personal tasks' }]
    },
  },
  watch: {
    task: {
      handler(task, previous) {
        if (task?.id !== previous?.id) this.expanded = false
        if (task?.projectId) this.loadPeople()
      },
      immediate: true,
    },
  },
  methods: {
    /** Read when the sheet renders, and again when a pick is chosen, so the dates are always today's. */
    duePicks() {
      return dueQuickPicks(todayInZone())
    },
    pickQuick(label) {
      const pick = this.duePicks().find((item) => item.label === label)
      if (pick) this.change({ dueDate: pick.value })
    },
    change(patch) {
      this.$emit('update', patch)
    },
    pickDate(value) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) this.change({ dueDate: value })
    },
    toggleAssignee(userId) {
      const next = this.assigned.includes(userId)
        ? this.assigned.filter((id) => id !== userId)
        : [...this.assigned, userId]
      this.change({ assigneeIds: next })
    },
    async loadPeople(force = false) {
      const projectId = this.task?.projectId
      if (!projectId || (!force && this.peopleFor === projectId && !this.peopleError)) return
      this.peopleFor = projectId
      this.peopleLoading = true
      this.peopleError = ''
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(projectId)}/assignees`)
        if (this.peopleFor === projectId) this.people = response?.data || []
      } catch (err) {
        if (this.peopleFor === projectId) this.peopleError = apiErrorMessage(err, 'Could not load people.')
      } finally {
        if (this.peopleFor === projectId) this.peopleLoading = false
      }
    },
  },
}
</script>
