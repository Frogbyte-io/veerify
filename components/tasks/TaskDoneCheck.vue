<template>
  <button
    type="button"
    role="checkbox"
    :aria-checked="done ? 'true' : 'false'"
    :aria-label="done ? `Reopen ${task.key}` : `Mark ${task.key} done`"
    :title="done ? 'Reopen (moves it to Todo)' : 'Mark done'"
    :data-testid="`task-done-${task.key}`"
    draggable="false"
    class="group/check relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors before:absolute before:-inset-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    :class="
      done
        ? 'border-success bg-success text-success-foreground'
        : 'border-muted-foreground/50 text-transparent hover:border-success hover:text-success'
    "
    @click.stop.prevent="$emit('toggle', task)"
    @pointerdown.stop
    @mousedown.stop
    @touchstart.stop
  >
    <Icon name="lucide:check" class="h-3 w-3" />
  </button>
</template>

<script>
/**
 * The round Done checkbox on task rows and cards: ticked moves the task to Done, unticked back to Todo. It stops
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
