<template>
  <Badge :variant="variant" class="text-xs" :data-status="status">{{ label }}</Badge>
</template>

<script>
const LABELS = { pending: 'Waiting for confirmation', confirmed: 'Subscribed', unsubscribed: 'Unsubscribed' }
const SHORT_LABELS = { pending: 'Pending', confirmed: 'Subscribed', unsubscribed: 'Unsubscribed' }

export default {
  name: 'NewsletterStatusBadge',
  props: {
    status: { type: String, required: true },
    short: { type: Boolean, default: false },
  },
  computed: {
    label() {
      return (this.short ? SHORT_LABELS : LABELS)[this.status] || this.status
    },
    variant() {
      if (this.status === 'confirmed') return 'default'
      if (this.status === 'pending') return 'secondary'
      return 'outline'
    },
  },
}
</script>
