<template>
  <Button
    v-if="pullRequests.length === 1"
    as-child
    variant="outline"
    size="sm"
    :class="buttonClass"
    :title="describe(first)"
  >
    <a :href="first.url" target="_blank" rel="noopener noreferrer" data-testid="task-pull-request">
      <Icon :name="iconOf(first)" :class="['h-3.5 w-3.5', toneOf(first)]" />
      <span>{{ label }} #{{ first.number }}</span>
    </a>
  </Button>
  <DropdownMenu v-else-if="pullRequests.length > 1">
    <DropdownMenuTrigger as-child>
      <Button variant="outline" size="sm" :class="buttonClass" data-testid="task-pull-requests">
        <Icon :name="iconOf(first)" :class="['h-3.5 w-3.5', toneOf(first)]" />
        <span>{{ pullRequests.length }} PRs</span>
        <Icon name="lucide:chevron-down" class="h-3.5 w-3.5 text-muted-foreground" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-80">
      <DropdownMenuItem v-for="pr in pullRequests" :key="`${pr.repoFullName}#${pr.number}`" as-child>
        <a
          :href="pr.url"
          target="_blank"
          rel="noopener noreferrer"
          class="flex items-start gap-2"
          :data-testid="`task-pull-request-${pr.number}`"
        >
          <Icon :name="iconOf(pr)" :class="['mt-0.5 h-4 w-4 shrink-0', toneOf(pr)]" />
          <span class="min-w-0">
            <span class="block truncate">{{ pr.title || `#${pr.number}` }}</span>
            <span class="block text-xs text-muted-foreground">{{ describe(pr) }}</span>
          </span>
        </a>
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script>
const STATE_LABELS = { open: 'Open', merged: 'Merged', closed: 'Closed' }

/**
 * The pull requests connected to a task on GitHub (#230 Stage C): one opens straight away, several from a menu. Shows
 * each one's state (open, draft, merged, closed).
 */
export default {
  name: 'TaskPullRequestButton',
  props: {
    /** `TaskDto.pullRequests` (open first). */
    pullRequests: { type: Array, default: () => [] },
    /** `PR` in a tight header, `Pull request` with room. */
    short: { type: Boolean, default: true },
  },
  computed: {
    first() {
      return this.pullRequests[0]
    },
    label() {
      return this.short ? 'PR' : 'Pull request'
    },
    buttonClass() {
      return 'h-7 gap-1 px-2 text-xs'
    },
  },
  methods: {
    iconOf(pr) {
      if (pr.state === 'merged') return 'lucide:git-merge'
      if (pr.state === 'closed') return 'lucide:git-pull-request-closed'
      return pr.draft ? 'lucide:git-pull-request-draft' : 'lucide:git-pull-request'
    },
    toneOf(pr) {
      if (pr.state === 'merged') return 'text-primary'
      if (pr.state === 'closed') return 'text-muted-foreground'
      return pr.draft ? 'text-muted-foreground' : 'text-success'
    },
    describe(pr) {
      const state = pr.state === 'open' && pr.draft ? 'Draft' : STATE_LABELS[pr.state] || pr.state
      return `${state} · ${pr.repoFullName}#${pr.number}`
    },
  },
}
</script>
