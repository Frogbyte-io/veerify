<template>
  <span v-if="github" class="inline-flex flex-wrap items-center gap-1" data-testid="task-github-badges">
    <a
      v-if="showNumber && github.number && github.url"
      :href="github.url"
      target="_blank"
      rel="noopener"
      class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
      :title="`${github.repoFullName}#${github.number} on GitHub`"
      data-testid="task-github-number"
      @click.stop
      @pointerdown.stop
    >
      <Icon name="lucide:github" class="h-3 w-3" />
      {{ repoName }}#{{ github.number }}
    </a>
    <span
      v-else-if="showNumber"
      class="inline-flex items-center gap-1 text-xs text-muted-foreground"
      :title="github.repoFullName"
      data-testid="task-github-number"
    >
      <Icon name="lucide:github" class="h-3 w-3" />
      Creating issue…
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

/** A task's GitHub issue (`repo#123`, opening it on GitHub) and its sync badges (conflict, unassigned on GitHub, broken, not syncing). */
export default {
  name: 'TaskGithubBadges',
  props: {
    /** `TaskDto.github`. */
    github: { type: Object, default: null },
    /** The issue number too (the card); the task page shows it next to its link instead. */
    showNumber: { type: Boolean, default: true },
  },
  computed: {
    repoName() {
      return (this.github?.repoFullName || '').split('/').pop()
    },
  },
  methods: {
    label(badge) {
      return githubBadgeLabel(badge, this.github)
    },
  },
}
</script>
