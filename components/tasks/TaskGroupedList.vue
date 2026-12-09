<template>
  <!-- Phones: full-bleed groups without card borders, as many rows on screen as fit. -->
  <div class="space-y-4 max-sm:-mx-4 max-sm:space-y-0" data-testid="task-groups">
    <Card
      v-for="group in groups"
      :key="group.id"
      class="max-sm:rounded-none max-sm:border-x-0 max-sm:border-t-0 max-sm:py-0 max-sm:shadow-none"
      :data-testid="`task-group-${group.id}`"
    >
      <CardContent class="p-0">
        <div
          v-if="group.label"
          class="flex items-center justify-between border-b px-4 py-2 max-sm:bg-muted/40 max-sm:py-1"
        >
          <h3 class="text-sm font-semibold max-sm:text-xs max-sm:text-muted-foreground">{{ group.label }}</h3>
          <Badge variant="secondary" class="font-mono">{{ group.tasks.length }}</Badge>
        </div>
        <ul class="text-sm">
          <TaskRow
            v-for="task in group.tasks"
            :key="task.id"
            :task="task"
            :to="link(task)"
            :quick-done="quickDone"
            :select-mode="selectMode"
            :selected="selectedIds.includes(task.id)"
            :secondary="showProject ? projectLabel(task) : statusLabel(task.status)"
            :show-labels="showLabels"
            @toggle-done="$emit('toggle-done', $event)"
            @done="$emit('done', $event)"
            @select="$emit('select', $event)"
            @actions="$emit('actions', $event)"
            @assign="$emit('assign', $event)"
          />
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
 * `selectMode` a click selects the row instead of opening it. Rows swipe and long-press on phones (`TaskRow`).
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
  emits: ['assign', 'toggle-done', 'done', 'select', 'actions'],
  methods: {
    link(task) {
      return taskHref(task, this.$route.fullPath)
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
