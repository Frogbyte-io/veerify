<template>
  <section class="space-y-2" data-testid="task-feedback">
    <h2 class="text-sm font-semibold">Linked feedback</h2>

    <div
      v-if="showCompletePrompt"
      class="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm"
      data-testid="task-complete-feedback-prompt"
    >
      <span
        >This task is done. {{ openPosts.length }} linked feedback
        {{ openPosts.length === 1 ? 'post is' : 'posts are' }} not completed yet.</span
      >
      <Button size="sm" :disabled="busy" data-testid="task-complete-feedback" @click="completeAll">
        Mark linked feedback completed
      </Button>
    </div>

    <ul v-if="posts.length" class="space-y-1 text-sm">
      <li
        v-for="post in posts"
        :key="post.id"
        class="flex items-center gap-2"
        :data-testid="`task-feedback-${post.id}`"
      >
        <NuxtLink :to="`/feedback/${post.id}`" class="truncate hover:underline">{{ post.title }}</NuxtLink>
        <Badge variant="outline" class="shrink-0" :data-testid="`task-feedback-status-${post.id}`">{{
          statusName(post.status)
        }}</Badge>
        <button
          type="button"
          class="ml-auto text-xs text-muted-foreground hover:text-destructive"
          :data-testid="`task-feedback-unlink-${post.id}`"
          @click="unlink(post)"
        >
          Unlink
        </button>
      </li>
    </ul>
    <Skeleton v-else-if="loading" class="h-8 w-full" />
    <p v-else-if="error" class="text-sm text-destructive">
      {{ error }} <button type="button" class="underline" @click="load()">Retry</button>
    </p>
    <p v-else class="text-sm text-muted-foreground">No linked feedback.</p>

    <!-- Results stay open while focus is anywhere in here, so they can be reached with Tab. -->
    <div ref="picker" class="relative" @focusout="onFocusOut" @keydown.escape="onEscape">
      <Input
        ref="searchInput"
        v-model="search"
        placeholder="Link feedback: search by title"
        aria-label="Search feedback to link"
        data-testid="task-feedback-search"
        @update:model-value="queueSearch"
      />
      <div
        v-if="results.length"
        class="absolute left-0 top-full z-20 mt-1 w-full rounded-md border bg-popover shadow-md"
      >
        <button
          v-for="result in results"
          :key="result.id"
          type="button"
          class="block w-full truncate px-3 py-1.5 text-left text-sm hover:bg-muted/60"
          :data-testid="`task-feedback-result-${result.id}`"
          @mousedown.prevent
          @click="link(result)"
        >
          {{ result.title }}
        </button>
      </div>
    </div>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

/**
 * Feedback posts linked to a task: link (search the project's posts), unlink, and, once the task is Done,
 * one click to mark the linked posts completed through the feedback status flow.
 */
export default {
  name: 'TaskFeedbackLinks',
  props: {
    api: { type: String, required: true },
    projectId: { type: String, required: true },
    taskStatus: { type: String, required: true },
    projectSlug: { type: String, required: true },
  },
  emits: ['changed'],
  data() {
    return {
      posts: [],
      loading: true,
      request: 0,
      search: '',
      results: [],
      searchTimer: null,
      searchRequest: 0,
      busy: false,
      // Whether the project's feedback statuses include `completed`; the prompt is only offered then.
      hasCompletedStatus: false,
      // The project's feedback status names by value, for the badges.
      statusNames: {},
      error: null,
    }
  },
  computed: {
    openPosts() {
      return this.posts.filter((post) => post.status !== 'completed')
    },
    showCompletePrompt() {
      return this.taskStatus === 'done' && this.openPosts.length > 0 && this.hasCompletedStatus
    },
  },
  watch: {
    api() {
      this.posts = []
      this.error = null
      this.loading = true
      this.load()
    },
    projectSlug: {
      immediate: true,
      handler() {
        this.loadStatuses()
      },
    },
  },
  mounted() {
    this.load()
  },
  beforeUnmount() {
    clearTimeout(this.searchTimer)
  },
  methods: {
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/feedback`)
        if (request !== this.request) return
        this.posts = response.data || []
        this.error = null
      } catch (err) {
        // Links already shown stay; with none shown, say the read failed rather than "No linked feedback".
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load linked feedback')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async loadStatuses() {
      const slug = this.projectSlug
      this.hasCompletedStatus = false
      this.statusNames = {}
      try {
        const response = await $fetch(`/api/projects/${encodeURIComponent(slug)}/statuses`)
        if (slug === this.projectSlug) {
          const statuses = response.data || []
          this.hasCompletedStatus = statuses.some((status) => status.value === 'completed')
          this.statusNames = Object.fromEntries(statuses.map((status) => [status.value, status.name]))
        }
      } catch {
        // Unknown statuses: keep the prompt hidden.
      }
    },
    statusName(value) {
      return this.statusNames[value] || value
    },
    /** Any change of the query drops shown results and answers to older queries. */
    queueSearch() {
      this.closeResults()
      this.searchTimer = setTimeout(this.runSearch, 250)
    },
    closeResults() {
      clearTimeout(this.searchTimer)
      this.searchRequest++
      this.results = []
    },
    onEscape() {
      this.closeResults()
      this.focusSearch()
    },
    focusSearch() {
      this.$refs.searchInput?.$el?.focus?.()
    },
    onFocusOut(event) {
      if (!this.$refs.picker?.contains(event.relatedTarget)) this.closeResults()
    },
    async runSearch() {
      const term = this.search.trim()
      const request = ++this.searchRequest
      if (!term) {
        this.results = []
        return
      }
      try {
        const response = await $fetch('/api/feedback', {
          query: { projectId: this.projectId, search: term, limit: 8 },
        })
        if (request !== this.searchRequest || term !== this.search.trim()) return
        const linked = new Set(this.posts.map((post) => post.id))
        this.results = (response.data?.items || []).filter((item) => !linked.has(item.id))
      } catch {
        if (request === this.searchRequest) this.results = []
      }
    },
    async link(result) {
      // Keyboard users picked from the list, which goes away: continue from the search box.
      this.focusSearch()
      this.results = []
      this.search = ''
      this.searchRequest++
      try {
        await $fetch(`${this.api}/feedback`, { method: 'POST', body: { feedbackId: result.id } })
        await this.load()
        this.$emit('changed')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not link the feedback'))
      }
    },
    async unlink(post) {
      try {
        await $fetch(`${this.api}/feedback/${post.id}`, { method: 'DELETE' })
        await this.load()
        this.$emit('changed')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not unlink the feedback'))
      }
    },
    async completeAll() {
      this.busy = true
      try {
        const response = await $fetch(`${this.api}/feedback/complete`, { method: 'POST' })
        const count = (response.data || []).length
        toast.success(count === 1 ? 'Marked 1 post completed' : `Marked ${count} posts completed`)
        await this.load()
      } catch (err) {
        if (apiErrorStatus(err) === 400) this.hasCompletedStatus = false
        toast.error(apiErrorMessage(err, 'Could not update the linked feedback'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
