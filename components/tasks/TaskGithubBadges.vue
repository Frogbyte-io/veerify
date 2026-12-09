<template>
  <span v-if="github" class="inline-flex flex-wrap items-center gap-1" data-testid="task-github-badges">
    <span
      v-if="showNumber"
      class="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground"
      :title="github.repoFullName"
      data-testid="task-github-number"
    >
      <Icon name="lucide:github" class="h-3 w-3" />
      {{ github.number ? `#${github.number}` : '…' }}
    </span>
    <Badge
      v-for="badge in github.badges"
      :key="badge"
      :variant="badge === 'conflict' || badge === 'broken' ? 'destructive' : 'outline'"
      class="px-1.5 py-0 text-[10px] font-normal"
      :data-testid="`task-github-badge-${badge}`"
    >
      {{ label(badge) }}
    </Badge>
  </span>
</template>

<script>
import { githubBadgeLabel } from '~/lib/task-github'

/** A task's GitHub issue number and its sync badges (conflict, unassigned on GitHub, broken, not syncing). */
export default {
  name: 'TaskGithubBadges',
  props: {
    /** `TaskDto.github`. */
    github: { type: Object, default: null },
    /** The issue number too (the card); the task page shows it next to its link instead. */
    showNumber: { type: Boolean, default: true },
  },
  methods: {
    label(badge) {
      return githubBadgeLabel(badge, this.github)
    },
  },
}
</script>
