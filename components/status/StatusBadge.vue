<template>
  <Badge as="span" :variant="tone.variant" class="gap-1.5" :data-status="status">
    <span :class="['h-1.5 w-1.5 rounded-full', tone.dot, status === 'down' ? 'animate-pulse' : '']" />
    {{ label }}
  </Badge>
</template>

<script>
import { STATUS_LABELS } from '~/lib/status-monitors'

const TONES = {
  up: { variant: 'success', dot: 'bg-success' },
  down: { variant: 'danger', dot: 'bg-destructive' },
  pending: { variant: 'muted', dot: 'bg-muted-foreground/60' },
  paused: { variant: 'muted', dot: 'bg-muted-foreground/40' },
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
