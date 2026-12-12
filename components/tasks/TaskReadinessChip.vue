<template>
  <Badge
    v-if="task.readiness"
    :variant="task.readiness === 'ready' ? 'info' : 'outline'"
    :class="task.readiness === 'blocked' ? 'border-dashed font-normal text-muted-foreground' : ''"
    :data-testid="`task-readiness-${task.readiness}`"
  >
    {{ task.readiness === 'ready' ? 'Ready' : 'Blocked' }}
  </Badge>
</template>

<script>
/** Ready or Blocked next to a task's status (Stage 12A, computed from what it needs); nothing otherwise. */
export default {
  name: 'TaskReadinessChip',
  props: {
    task: { type: Object, required: true },
  },
}
</script>
