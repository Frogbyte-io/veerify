<template>
  <div class="space-y-4" data-testid="task-groups">
    <Card v-for="group in groups" :key="group.id" :data-testid="`task-group-${group.id}`">
      <CardContent class="overflow-x-auto p-0">
        <div class="flex items-center justify-between border-b px-4 py-2">
          <h3 class="text-sm font-semibold">{{ group.label }}</h3>
          <Badge variant="secondary" class="font-mono">{{ group.tasks.length }}</Badge>
        </div>
        <ul class="text-sm">
          <li
            v-for="task in group.tasks"
            :key="task.id"
            class="flex min-h-11 items-center gap-3 border-b px-4 py-2 last:border-0 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
            :class="{ 'bg-primary/5': selectMode && selectedIds.includes(task.id) }"
            tabindex="0"
            :aria-selected="selectMode ? (selectedIds.includes(task.id) ? 'true' : 'false') : undefined"
            :data-task-id="task.id"
            :data-testid="`task-row-${task.key}`"
            @click.capture="blockLinkInSelectMode"
            @click="selectMode && $emit('select', task)"
          >
            <Checkbox
              v-if="selectMode"
              :model-value="selectedIds.includes(task.id)"
              :aria-label="`Select ${task.key}`"
              :data-testid="`task-select-${task.key}`"
              @update:model-value="$emit('select', task)"
              @click.stop
            />
            <TaskDoneCheck v-if="quickDone" :task="task" @toggle="$emit('toggle-done', task)" />
            <span class="w-16 shrink-0 font-mono text-xs text-muted-foreground sm:w-20">{{ task.key }}</span>
            <NuxtLink
              :to="link(task)"
              class="min-w-0 flex-1 truncate font-medium hover:underline"
              :class="{ 'text-muted-foreground line-through': task.status === 'done' }"
              :data-testid="`task-row-link-${task.key}`"
              >{{ task.title }}</NuxtLink
            >
            <span v-if="showLabels && task.labels?.length" class="hidden shrink-0 flex-wrap gap-1 sm:flex">
              <TaskLabelChip v-for="label in task.labels" :key="label.id" :label="label" />
            </span>
            <span v-if="showProject" class="hidden shrink-0 whitespace-nowrap text-muted-foreground sm:inline">
              {{ projectLabel(task) }}
            </span>
            <span v-else class="hidden shrink-0 whitespace-nowrap sm:inline">{{ statusLabel(task.status) }}</span>
            <TaskMeta :priority="task.priority" only="priority" labels class="hidden shrink-0 md:inline-flex" />
            <TaskDueDate :date="task.dueDate" :status="task.status" class="shrink-0" />
            <TaskAssignees :assignees="task.assignees" class="hidden shrink-0 sm:flex" />
          </li>
        </ul>
      </CardContent>
    </Card>
  </div>
</template>

<script>
import { TASK_STATUS_LABELS } from '~/lib/tasks'
import { projectLabelAmong, taskHref } from '~/lib/tasks-view'

/**
 * Tasks from several projects (and personal ones) in titled groups. Rows link to the task page in the task's
 * own project, so a task of another workspace opens there. With `showProject` (grouped by status) each row
 * names its project instead of its status. With `quickDone` each row has the round Done checkbox; in
 * `selectMode` a click selects the row instead of opening it.
 */
export default {
  name: 'TaskGroupedList',
  props: {
    groups: { type: Array, required: true },
    projects: { type: Array, default: () => [] },
    showProject: { type: Boolean, default: false },
    quickDone: { type: Boolean, default: false },
    selectMode: { type: Boolean, default: false },
    selectedIds: { type: Array, default: () => [] },
    // Each row's label chips (the project list grouped by label).
    showLabels: { type: Boolean, default: false },
  },
  emits: ['toggle-done', 'select'],
  methods: {
    link(task) {
      return taskHref(task, this.$route.fullPath)
    },
    /** Select mode: a click on the title selects the row (bubbling to it) instead of opening the task. */
    blockLinkInSelectMode(event) {
      if (this.selectMode && event.target?.closest?.('a')) event.preventDefault()
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    projectLabel(task) {
      if (!task.projectId) return 'Personal'
      const project = this.projects.find((item) => item.id === task.projectId)
      return project ? projectLabelAmong(project, this.projects) : ''
    },
  },
}
</script>
