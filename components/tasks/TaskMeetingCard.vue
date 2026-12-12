<template>
  <section v-if="!summary || summary.enabled !== false" class="space-y-1" data-testid="task-meeting-card">
    <h2 class="px-2 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Meeting</h2>
    <div v-if="loading && !summary" class="space-y-2 rounded-lg border bg-card p-2.5">
      <Skeleton class="h-4 w-32" />
      <Skeleton class="h-3 w-40" />
    </div>
    <div v-else-if="error" class="space-y-2 rounded-lg border bg-card p-2.5 text-xs">
      <p class="text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" class="h-7" @click="load">Retry</Button>
    </div>
    <div v-else-if="summary" class="grid gap-1.5 rounded-lg border bg-card p-2.5">
      <b class="truncate text-[13px]" data-testid="task-meeting-card-name">
        {{ summary.settings.configured ? summary.settings.name : 'No weekly meeting yet' }}
      </b>
      <span class="text-xs text-muted-foreground" data-testid="task-meeting-card-when">
        <template v-if="summary.open">Under way since {{ time(summary.open.startedAt) }}</template>
        <template v-else-if="summary.settings.configured">{{ when }}</template>
        <template v-else>Set a weekly time to get an agenda from this project’s tasks.</template>
        <template v-if="items"> · {{ items === 1 ? '1 item' : `${items} items` }} to go through</template>
      </span>
      <div class="flex items-center justify-between gap-1.5">
        <span class="min-w-0 truncate text-xs text-muted-foreground">
          <template v-if="summary.last">Last: {{ day(summary.last.startedAt) }}</template>
          <NuxtLink
            v-else-if="!summary.settings.configured && canManage"
            :to="{ path: '/tasks/settings', query: { project: projectId, tab: 'meeting' } }"
            class="text-primary hover:underline"
            data-testid="task-meeting-card-setup"
          >
            Set it up
          </NuxtLink>
        </span>
        <Button size="sm" class="h-7 shrink-0 px-2.5" data-testid="task-meeting-card-start" @click="$emit('start')">
          <Icon name="lucide:play" class="mr-1 h-3.5 w-3.5" />
          {{ summary.open ? 'Join' : 'Start' }}
        </Button>
      </div>
      <NuxtLink
        v-if="summary.last"
        :to="{ path: '/tasks/meetings', query: { project: projectId } }"
        class="text-xs text-muted-foreground hover:text-foreground hover:underline"
        data-testid="task-meeting-card-history"
      >
        Past meetings
      </NuxtLink>
    </div>
  </section>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'

/**
 * The project's weekly meeting in the Tasks views column (Stage 12H): its name, next time, how many items the agenda
 * has now, and Start (Join while one is under way). `reloadToken` re-reads it (after a meeting, on task changes).
 * Hidden when the workspace switched the meeting off; `enabled` tells the page (its Meeting button) after each read.
 */
export default {
  name: 'TaskMeetingCard',
  props: {
    projectId: { type: String, required: true },
    canManage: { type: Boolean, default: false },
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['start', 'enabled'],
  data() {
    return { summary: null, loading: true, error: null, request: 0 }
  },
  computed: {
    items() {
      const counts = this.summary?.counts
      return counts ? counts.wins + counts.cards : 0
    },
    when() {
      const at = new Date(this.summary.nextAt)
      return `${at.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · ${this.time(at)}`
    },
  },
  watch: {
    projectId() {
      this.summary = null
      this.load()
    },
    reloadToken() {
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    day(value) {
      return new Date(value).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    },
    time(value) {
      return new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    },
    async load() {
      const request = ++this.request
      const id = this.projectId
      this.loading = true
      this.error = null
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(id)}/meeting`)
        if (request === this.request) {
          this.summary = response.data
          this.$emit('enabled', response.data?.enabled !== false)
        }
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load the meeting')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
  },
}
</script>
