<template>
  <Button
    variant="outline"
    :disabled="loading || busy"
    :title="followersTitle"
    data-testid="task-follow"
    :data-following="following ? 'true' : 'false'"
    @click="toggle"
  >
    <Icon :name="following ? 'lucide:bell-ring' : 'lucide:bell'" class="mr-2 h-4 w-4" />
    {{ following ? 'Following' : 'Follow' }}
    <span v-if="followers.length" class="ml-2 text-xs text-muted-foreground" data-testid="task-follower-count">{{
      followers.length
    }}</span>
  </Button>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/**
 * Follow / Following on a task page: followers are notified of status changes, comments and assignee changes.
 * `api` is the task's API path.
 */
export default {
  name: 'TaskFollowButton',
  props: { api: { type: String, required: true } },
  data() {
    return { following: false, followers: [], loading: true, busy: false, request: 0 }
  },
  computed: {
    followersTitle() {
      if (!this.followers.length) return 'Nobody follows this task yet'
      return `Followers: ${this.followers.map((person) => person.name).join(', ')}`
    },
  },
  watch: {
    api() {
      this.following = false
      this.followers = []
      this.loading = true
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    apply(state) {
      this.following = Boolean(state?.following)
      this.followers = state?.followers || []
    },
    /** Quietly re-reads the followers (also after an assignment or mention made the viewer follow). */
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/followers`)
        if (request === this.request) this.apply(response.data)
      } catch {
        // Keep what is shown; the next change tries again.
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async toggle() {
      const api = this.api
      const started = this.request
      this.busy = true
      try {
        const response = await $fetch(`${api}/follow`, { method: this.following ? 'DELETE' : 'POST' })
        if (api === this.api) {
          // Newer than any load still in flight, which may have read the followers before this change.
          this.request++
          this.apply(response.data)
          // A reload asked for meanwhile (an assignment or mention) may follow this change: read again.
          if (this.request !== started + 1) this.load()
        }
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change following'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
