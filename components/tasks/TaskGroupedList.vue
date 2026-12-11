<template>
  <!-- One flat list (Stage 11): groups are small titled sections, rows are divided by hairlines; full-bleed on phones. -->
  <div class="border-t max-sm:-mx-4" data-testid="task-groups">
    <section v-for="group in groups" :key="group.id" :data-testid="`task-group-${group.id}`">
      <h3
        v-if="group.label"
        class="flex items-center gap-1.5 px-4 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        <Icon v-if="group.id === 'personal'" name="lucide:lock" class="h-3 w-3" />
        <span>{{ group.label }}</span>
        <span>· {{ group.tasks.length }}</span>
      </h3>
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
          :current="isCurrent(task)"
          :actions="rowActions"
          @open="$emit('open', $event)"
          @open-full="$emit('open-full', $event)"
          @toggle-done="$emit('toggle-done', $event)"
          @done="$emit('done', $event)"
          @select="$emit('select', $event)"
          @actions="$emit('actions', $event)"
          @assign="$emit('assign', $event)"
        />
      </ul>
    </section>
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
    /** Where a row leads (default: the task page); the Tasks page opens its detail panel instead. */
    taskLink: { type: Function, default: null },
    /** The task the pane shows (#230): its key and space (a project id, or `personal`). */
    currentKey: { type: String, default: '' },
    currentSpace: { type: String, default: '' },
    /** `TaskRow`'s `actions`: Done and Assign always, or only ⋯ on hover while the pane shows the task. */
    rowActions: { type: String, default: 'always' },
  },
  emits: ['assign', 'toggle-done', 'done', 'select', 'actions', 'open', 'open-full'],
  methods: {
    isCurrent(task) {
      if (!this.currentKey || task.key !== this.currentKey) return false
      return !this.currentSpace || (task.projectId || 'personal') === this.currentSpace
    },
    link(task) {
      return this.taskLink ? this.taskLink(task) : taskHref(task, this.$route.fullPath)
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
