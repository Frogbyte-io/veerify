<template>
  <section class="space-y-2" data-testid="task-activity">
    <h2 class="text-sm font-semibold">Activity</h2>
    <Skeleton v-if="loading" class="h-12 w-full" />
    <ol v-else class="space-y-1 text-xs text-muted-foreground">
      <li v-for="entry in entries" :key="entry.id" :data-testid="`task-activity-${entry.kind}`">
        <span class="font-medium text-foreground">{{ entry.actor?.name || 'Someone' }}</span>
        {{ describe(entry) }} · {{ formatDate(entry.createdAt) }}
      </li>
    </ol>
  </section>
</template>

<script>
import { describeTaskActivity } from '~/lib/task-activity'

/** The task's activity log, oldest first. `api` is the task's API path. */
export default {
  name: 'TaskActivity',
  props: {
    api: { type: String, required: true },
    members: { type: Array, default: () => [] },
  },
  data() {
    return { entries: [], loading: true, request: 0 }
  },
  watch: {
    api() {
      this.entries = []
      this.loading = true
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/activity`)
        if (request === this.request) this.entries = response.data || []
      } catch {
        // Keep what is shown; the next change tries again.
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    describe(entry) {
      const name = (userId) => this.members.find((person) => person.userId === userId)?.name || 'someone'
      return describeTaskActivity(entry, name)
    },
    formatDate(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
  },
}
</script>
