<template>
  <button
    v-if="task"
    type="button"
    class="inline rounded text-left hover:underline"
    :title="`Open ${task.key}`"
    :data-testid="`task-plan-ref-${task.key}`"
    @click="$emit('open', task)"
  >
    <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
    {{ task.title }}
  </button>
  <span v-else class="text-muted-foreground">a task that is gone</span>
</template>

<script>
/** A task named in a plan suggestion (Stage 12I): key and title; a click opens it. */
export default {
  name: 'TaskPlanTaskRef',
  props: {
    /** `{ id, key, title }`, or null when the task is gone. */
    task: { type: Object, default: null },
  },
  emits: ['open'],
}
</script>
