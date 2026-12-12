<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 20 20"
    :class="colorClass"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    :role="label ? 'img' : undefined"
    :data-status="status"
  >
    <template v-if="status === 'done'">
      <circle cx="10" cy="10" r="8" fill="currentColor" />
      <path
        d="m6.5 10.2 2.4 2.3 4.6-4.8"
        fill="none"
        stroke="var(--background)"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>
    <template v-else>
      <circle
        cx="10"
        cy="10"
        r="7.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        :stroke-dasharray="status === 'backlog' ? '2.6 2.4' : undefined"
      />
      <path v-if="status === 'in_progress'" d="M10 5.5a4.5 4.5 0 0 1 0 9z" fill="currentColor" />
      <path v-else-if="status === 'review'" d="M10 5.5a4.5 4.5 0 1 1-4.5 4.5H10z" fill="currentColor" />
      <path
        v-else-if="status === 'waiting'"
        d="M10 6v4.2l2.6 1.6"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>
  </svg>
</template>

<script>
/**
 * A task's status as a progress circle, like GitHub's: dashed (Backlog), empty ring (Todo), half filled (In progress),
 * three quarters (Review), clock hands (Waiting), filled check (Done). Colours come from the `--task-*` tokens.
 */
export default {
  name: 'TaskStatusIcon',
  props: {
    status: { type: String, required: true },
    size: { type: Number, default: 18 },
    /** Accessible name; without it the icon is decorative. */
    label: { type: String, default: '' },
  },
  computed: {
    colorClass() {
      return {
        backlog: 'text-task-closed',
        todo: 'text-task-open',
        in_progress: 'text-task-progress',
        waiting: 'text-task-waiting',
        review: 'text-task-review',
        done: 'text-task-closed',
      }[this.status]
    },
  },
}
</script>
