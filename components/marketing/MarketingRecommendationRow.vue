<template>
  <li
    class="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start"
    data-testid="recommendation"
    :data-kind="item.kind"
  >
    <div class="min-w-0 flex-1">
      <p class="text-sm font-medium break-words">{{ item.title }}</p>
      <p class="mt-0.5 text-[13px] text-muted-foreground break-words">{{ item.evidence }}</p>
      <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
        <template v-if="item.status === 'open'">
          <Badge :variant="item.impact === 3 ? 'success' : 'muted'">{{ levels[item.impact] }} impact</Badge>
          <Badge variant="muted">{{ efforts[item.effort] }}</Badge>
        </template>
        <span v-if="note" class="text-xs text-muted-foreground">{{ note }}</span>
      </div>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <Button v-if="!isOpen" size="sm" variant="outline" :disabled="busy" @click="$emit('decide', { status: 'open' })">
        {{ item.status === 'open' ? 'Show now' : 'Reopen' }}
      </Button>
      <template v-else>
        <Button as-child size="sm" variant="outline">
          <NuxtLink :to="item.actionUrl" :aria-label="`Open: ${item.title}`" data-testid="recommendation-open">
            Open
          </NuxtLink>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              size="icon-sm"
              variant="ghost"
              :disabled="busy"
              :aria-label="`More for: ${item.title}`"
              data-testid="recommendation-menu"
            >
              <Icon name="lucide:ellipsis" class="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem data-testid="recommendation-done" @select="$emit('decide', { status: 'done' })">
              <Icon name="lucide:check" class="h-4 w-4" />
              Mark done
            </DropdownMenuItem>
            <DropdownMenuItem
              v-for="option in snoozes"
              :key="option.days"
              @select="$emit('decide', { status: 'open', snoozeDays: option.days })"
            >
              <Icon name="lucide:alarm-clock" class="h-4 w-4" />
              {{ option.label }}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-testid="recommendation-dismiss" @select="$emit('decide', { status: 'dismissed' })">
              <Icon name="lucide:x" class="h-4 w-4" />
              Dismiss
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </template>
    </div>
  </li>
</template>

<script>
export default {
  name: 'MarketingRecommendationRow',

  props: {
    item: { type: Object, required: true },
    snoozed: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
  },

  emits: ['decide'],

  data() {
    return {
      levels: { 1: 'Low', 2: 'Medium', 3: 'High' },
      efforts: { 1: 'Quick', 2: 'Some work', 3: 'Bigger job' },
      snoozes: [
        { days: 7, label: 'Snooze for a week' },
        { days: 30, label: 'Snooze for a month' },
      ],
    }
  },

  computed: {
    isOpen() {
      return this.item.status === 'open' && !this.snoozed
    },
    note() {
      const { status, closedBy, closedAt, snoozedUntil } = this.item
      if (status === 'dismissed') return `Dismissed ${this.formatDate(closedAt)}`
      if (status === 'done') {
        return closedBy === 'data' ? `Solved, seen ${this.formatDate(closedAt)}` : `Done ${this.formatDate(closedAt)}`
      }
      return this.snoozed ? `Back ${this.formatDate(snoozedUntil)}` : ''
    },
  },

  methods: {
    formatDate(value) {
      return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    },
  },
}
</script>
