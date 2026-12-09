<template>
  <button
    type="button"
    role="checkbox"
    :aria-checked="done ? 'true' : 'false'"
    :aria-label="done ? `Reopen ${task.key}` : `Mark ${task.key} done`"
    :title="done ? 'Reopen (moves it to Todo)' : 'Mark done'"
    :data-testid="`task-done-${task.key}`"
    draggable="false"
    class="group/check relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-opacity before:absolute before:-inset-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    @click.stop.prevent="$emit('toggle', task)"
    @pointerdown.stop
    @mousedown.stop
    @touchstart.stop
  >
    <!-- The task's progress; on hover (pointers) it previews the Done check. -->
    <TaskStatusIcon :status="task.status" :class="done ? '' : 'group-hover/check:hidden'" />
    <TaskStatusIcon v-if="!done" status="done" class="hidden opacity-60 group-hover/check:block" />
  </button>
</template>

<script>
/**
 * The status circle on task rows and cards (`TaskStatusIcon`) doubles as the Done checkbox: a click moves the task to
 * Done, on a Done task back to Todo. It stops
 * pointer events so a board card never starts a drag from it, and has a 36 px touch target.
 */
export default {
  name: 'TaskDoneCheck',
  props: {
    task: { type: Object, required: true },
  },
  emits: ['toggle'],
  computed: {
    done() {
      return this.task.status === 'done'
    },
  },
}
</script>
