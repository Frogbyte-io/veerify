<template>
  <SettingsSection title="Audit history" class="self-start" data-testid="audit-history">
    <ul class="divide-y">
      <li v-for="item in audits" :key="item.id">
        <button
          type="button"
          class="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted/50"
          :class="item.id === selectedId ? 'bg-muted' : ''"
          :data-testid="`audit-history-${item.id}`"
          @click="$emit('select', item.id)"
        >
          <span class="w-8 text-base font-semibold tabular-nums">{{ item.score === null ? '-' : item.score }}</span>
          <span class="min-w-0 flex-1">
            <span class="block">{{ formatDate(item.finishedAt || item.startedAt) }}</span>
            <span class="block text-xs text-muted-foreground">
              {{ triggerLabel(item.trigger) }}, {{ item.mode === 'full' ? 'full crawl' : 'basic' }}
            </span>
          </span>
          <Badge v-if="item.status !== 'done'" :variant="item.status === 'failed' ? 'danger' : 'muted'">
            {{ item.status }}
          </Badge>
        </button>
      </li>
    </ul>
  </SettingsSection>
</template>

<script>
const TRIGGERS = { auto: 'First audit', schedule: 'Weekly', manual: 'Manual' }

export default {
  name: 'MarketingAuditHistory',

  props: {
    audits: { type: Array, default: () => [] },
    selectedId: { type: String, default: null },
  },

  emits: ['select'],

  methods: {
    triggerLabel(trigger) {
      return TRIGGERS[trigger] || trigger
    },
    formatDate(value) {
      if (!value) return 'Pending'
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
  },
}
</script>
