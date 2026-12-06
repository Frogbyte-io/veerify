<template>
  <Card
    class="group cursor-grab select-none transition-all hover:border-primary/50 active:cursor-grabbing"
    :data-testid="`task-card-${task.key}`"
    :data-task-id="task.id"
    @click="$emit('open', task)"
  >
    <CardContent class="space-y-3 p-4">
      <div class="flex items-center justify-between gap-2">
        <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
        <TaskMeta :type="task.type" :priority="task.priority" />
      </div>
      <h4 class="line-clamp-3 text-sm font-medium leading-tight">{{ task.title }}</h4>
      <div v-if="task.assignees.length" class="flex justify-end">
        <TaskAssignees :assignees="task.assignees" />
      </div>
    </CardContent>
  </Card>
</template>

<script>
/** A task on the board, in the feedback kanban's card style. */
export default {
  name: 'TaskCard',
  props: {
    task: { type: Object, required: true },
  },
  emits: ['open'],
}
</script>
