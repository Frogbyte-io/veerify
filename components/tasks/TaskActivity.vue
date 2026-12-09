<template>
  <section class="space-y-2" data-testid="task-activity">
    <h2 class="text-sm font-semibold">Activity</h2>
    <Skeleton v-if="loading" class="h-12 w-full" />
    <p v-else-if="error && !entries.length" class="text-sm text-destructive">
      {{ error }} <button type="button" class="underline" @click="load()">Retry</button>
    </p>
    <ol v-else class="space-y-1 text-xs text-muted-foreground">
      <li v-for="entry in entries" :key="entry.id" :data-testid="`task-activity-${entry.kind}`">
        <span class="font-medium text-foreground">{{ actorName(entry) }}</span>
        {{ describe(entry) }} · {{ formatDate(entry.createdAt) }}
      </li>
    </ol>
  </section>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { describeTaskActivity } from '~/lib/task-activity'

/** The task's activity log, oldest first. `api` is the task's API path. */
export default {
  name: 'TaskActivity',
  props: {
    api: { type: String, required: true },
    members: { type: Array, default: () => [] },
  },
  data() {
    return { entries: [], loading: true, error: null, request: 0 }
  },
  watch: {
    api() {
      this.entries = []
      this.error = null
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
        if (request !== this.request) return
        this.entries = response.data || []
        this.error = null
      } catch (err) {
        // Entries already shown stay; with none shown, say the read failed rather than an empty log.
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load activity')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    describe(entry) {
      const name = (userId) => this.members.find((person) => person.userId === userId)?.name || 'someone'
      return describeTaskActivity(entry, name)
    },
    /** Who did it: the Veerify user, else the GitHub login of a change that came from GitHub. */
    actorName(entry) {
      if (entry.actor?.name) return entry.actor.name
      if (entry.data?.source === 'github' && entry.data.login) return `${entry.data.login} (GitHub)`
      return 'Someone'
    },
    formatDate(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
  },
}
</script>
