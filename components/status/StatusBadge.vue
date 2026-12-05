<template>
  <span
    :class="['inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', tone.badge]"
    :data-status="status"
  >
    <span :class="['h-2 w-2 rounded-full', tone.dot, status === 'down' ? 'animate-pulse' : '']" />
    {{ label }}
  </span>
</template>

<script>
import { STATUS_LABELS } from '~/lib/status-monitors'

const TONES = {
  up: { badge: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-500' },
  down: { badge: 'bg-red-500/10 text-red-700 dark:text-red-400', dot: 'bg-red-500' },
  pending: { badge: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground/60' },
  paused: { badge: 'bg-muted text-muted-foreground', dot: 'bg-muted-foreground/40' },
}

export default {
  name: 'StatusBadge',
  props: {
    status: { type: String, required: true },
  },
  computed: {
    tone() {
      return TONES[this.status] || TONES.pending
    },
    label() {
      return STATUS_LABELS[this.status] || this.status
    },
  },
}
</script>
