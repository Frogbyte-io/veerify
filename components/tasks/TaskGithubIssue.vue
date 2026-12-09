<template>
  <section class="space-y-1.5 border-t pt-4" data-testid="task-github-issue">
    <span class="text-xs text-muted-foreground">GitHub issue</span>
    <div class="flex items-center gap-1.5">
      <Icon name="lucide:github" class="h-4 w-4 shrink-0" />
      <a
        v-if="github.url"
        :href="github.url"
        target="_blank"
        rel="noopener noreferrer"
        class="truncate font-medium hover:underline"
        data-testid="task-github-issue-link"
        >{{ github.repoFullName }}#{{ github.number }}</a
      >
      <span v-else class="truncate font-medium">{{ github.repoFullName }}</span>
    </div>
    <TaskGithubBadges v-if="github.badges.length" :github="github" :show-number="false" />
    <p
      :class="[
        'text-xs',
        (github.syncState === 'syncing' || github.syncState === 'pending') && !github.conflictFields.length
          ? 'text-muted-foreground'
          : 'text-destructive',
      ]"
      data-testid="task-github-sync"
    >
      {{ sentence }}
    </p>
    <p v-if="github.oneWay" class="text-xs text-muted-foreground" data-testid="task-github-one-way">
      One-way sync (GitHub → Veerify): changes here are not sent to GitHub.
    </p>
    <Button
      v-if="github.conflictFields.length && api"
      variant="outline"
      size="sm"
      class="w-full"
      data-testid="task-github-resolve"
      @click="showConflict = true"
    >
      <Icon name="lucide:git-merge" class="mr-2 h-4 w-4" />
      Resolve conflict
    </Button>
    <TaskConflictDialog
      v-if="api && github.conflictFields.length"
      v-model:open="showConflict"
      :github="github"
      :api="api"
      @resolved="$emit('changed')"
    />
    <div v-if="github.githubOnlyAssignees.length" class="space-y-1" data-testid="task-github-only-assignees">
      <span class="text-xs text-muted-foreground">Also assigned on GitHub</span>
      <div class="flex flex-wrap gap-1.5">
        <span
          v-for="person in github.githubOnlyAssignees"
          :key="person.id"
          class="rounded-full border px-2.5 py-1 text-xs text-muted-foreground"
          >@{{ person.login }}</span
        >
      </div>
    </div>
  </section>
</template>

<script>
import { githubSyncSentence } from '~/lib/task-github'

/**
 * The task page's GitHub section: the linked issue, its sync state, GitHub assignees who are not in Veerify, and the
 * conflict dialog (07B).
 */
export default {
  name: 'TaskGithubIssue',
  props: {
    /** `TaskDto.github`. */
    github: { type: Object, required: true },
    /** The task's API base; without it the section is read-only. */
    api: { type: String, default: '' },
  },
  emits: ['changed'],
  data() {
    return { showConflict: false, pendingTimer: null, pendingChecks: 0 }
  },
  watch: {
    'github.state': {
      immediate: true,
      handler(state) {
        this.stopPendingChecks()
        if (state === 'pending_create' && this.api) this.schedulePendingCheck()
      },
    },
  },
  beforeUnmount() {
    this.stopPendingChecks()
  },
  methods: {
    /**
     * While the issue is being created the page looks again every few seconds (the worker also announces it; this
     * covers a missed announcement), for at most about two minutes.
     */
    schedulePendingCheck() {
      if (this.pendingChecks >= 40) return
      this.pendingTimer = setTimeout(() => {
        this.pendingChecks++
        this.$emit('changed')
        if (this.github.state === 'pending_create') this.schedulePendingCheck()
      }, 3000)
    },
    stopPendingChecks() {
      if (this.pendingTimer) clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    },
  },
  computed: {
    sentence() {
      return githubSyncSentence(this.github)
    },
  },
}
</script>
