<template>
  <div class="space-y-4" data-testid="task-groups">
    <Card v-for="group in groups" :key="group.id" :data-testid="`task-group-${group.id}`">
      <CardContent class="overflow-x-auto p-0">
        <div class="flex items-center justify-between border-b px-4 py-2">
          <h3 class="text-sm font-semibold">{{ group.label }}</h3>
          <Badge variant="secondary" class="font-mono">{{ group.tasks.length }}</Badge>
        </div>
        <table class="w-full text-sm">
          <tbody>
            <tr
              v-for="task in group.tasks"
              :key="task.id"
              class="border-b last:border-0 hover:bg-muted/50"
              :data-testid="`task-row-${task.key}`"
            >
              <td class="w-28 whitespace-nowrap px-4 py-2 font-mono text-xs text-muted-foreground">{{ task.key }}</td>
              <td class="px-4 py-2 font-medium">
                <NuxtLink :to="link(task)" class="hover:underline" :data-testid="`task-row-link-${task.key}`">{{
                  task.title
                }}</NuxtLink>
              </td>
              <td v-if="showLabels" class="px-4 py-2">
                <div class="flex flex-wrap gap-1">
                  <TaskLabelChip v-for="label in task.labels" :key="label.id" :label="label" />
                </div>
              </td>
              <td v-if="showProject" class="whitespace-nowrap px-4 py-2 text-muted-foreground">
                {{ projectLabel(task) }}
              </td>
              <td v-else class="whitespace-nowrap px-4 py-2">{{ statusLabel(task.status) }}</td>
              <td class="px-4 py-2"><TaskMeta :priority="task.priority" only="priority" labels /></td>
              <td class="w-24 px-4 py-2"><TaskDueDate :date="task.dueDate" :status="task.status" /></td>
              <td class="px-4 py-2"><TaskAssignees :assignees="task.assignees" /></td>
            </tr>
          </tbody>
        </table>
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
 * names its project instead of its status.
 */
export default {
  name: 'TaskGroupedList',
  props: {
    groups: { type: Array, required: true },
    projects: { type: Array, default: () => [] },
    showProject: { type: Boolean, default: false },
    // Each row's label chips (the project list grouped by label).
    showLabels: { type: Boolean, default: false },
  },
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
