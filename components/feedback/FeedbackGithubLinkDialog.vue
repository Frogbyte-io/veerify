<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="sm:max-w-[560px]" data-testid="feedback-github-link-dialog">
      <DialogHeader>
        <DialogTitle>Link GitHub issue</DialogTitle>
        <DialogDescription>
          Choose an issue in {{ repository?.fullName || repositoryName || 'the feedback repository' }}. Closing it on
          GitHub completes this post.
        </DialogDescription>
      </DialogHeader>
      <Input
        v-model="query"
        placeholder="Search by words, number or link"
        aria-label="Search GitHub issues"
        maxlength="200"
        data-testid="feedback-github-link-search"
        @update:model-value="queueSearch"
      />
      <div class="h-72 overflow-y-auto rounded-md border">
        <div v-if="loading" class="space-y-2 p-3" data-testid="feedback-github-link-loading">
          <Skeleton v-for="n in 5" :key="n" class="h-8 w-full" />
        </div>
        <div v-else-if="error" class="space-y-3 p-4 text-sm" data-testid="feedback-github-link-error">
          <p class="text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="search">Retry</Button>
        </div>
        <p v-else-if="!issues.length" class="p-4 text-sm text-muted-foreground">
          {{ query.trim() ? 'No issue matches.' : 'This repository has no open issues.' }}
        </p>
        <ul v-else class="divide-y">
          <li v-for="issue in issues" :key="issue.number">
            <button
              type="button"
              class="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60 focus-visible:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
              :disabled="issue.taken || linking !== null"
              :data-testid="`feedback-github-link-issue-${issue.number}`"
              @click="link(issue)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ issue.title }}</span>
                <span class="block text-xs text-muted-foreground">
                  #{{ issue.number }}{{ issue.taken ? ' · linked to another post' : '' }}
                </span>
              </span>
              <Icon v-if="linking === issue.number" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              <Badge v-else :variant="issue.state === 'open' ? 'success' : 'muted'">
                {{ issue.state === 'open' ? 'Open' : 'Closed' }}
              </Badge>
            </button>
          </li>
        </ul>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/** Finds an existing issue of the project's feedback repository and links the post to it (#17). */
export default {
  name: 'FeedbackGithubLinkDialog',
  props: {
    open: { type: Boolean, required: true },
    feedbackId: { type: String, required: true },
    repositoryName: { type: String, default: '' },
  },
  emits: ['update:open', 'linked'],
  data() {
    return {
      query: '',
      repository: null,
      issues: [],
      loading: true,
      error: null,
      linking: null,
      timer: null,
      request: 0,
    }
  },
  watch: {
    open: {
      immediate: true,
      handler(open) {
        clearTimeout(this.timer)
        this.request++
        if (!open) return
        this.query = ''
        this.search()
      },
    },
  },
  beforeUnmount() {
    clearTimeout(this.timer)
    this.request++
  },
  methods: {
    /** Answers to an older query are dropped as soon as the query changes. */
    queueSearch() {
      clearTimeout(this.timer)
      this.request++
      this.loading = true
      this.timer = setTimeout(this.search, 300)
    },
    async search() {
      const request = ++this.request
      this.loading = true
      this.error = null
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/github-issues`, {
          query: { q: this.query.trim() },
        })
        if (request !== this.request) return
        this.repository = response.data.repository
        this.issues = response.data.issues
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load GitHub issues')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async link(issue) {
      if (this.linking !== null) return
      this.linking = issue.number
      try {
        await $fetch(`/api/feedback/${this.feedbackId}/github-issue`, {
          method: 'PUT',
          body: { connectionId: this.repository.connectionId, number: issue.number },
        })
        toast.success(`Linked to #${issue.number}`)
        this.$emit('linked')
        this.$emit('update:open', false)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not link the issue'))
        // What was listed may be out of date (taken meanwhile, another repository chosen).
        void this.search()
      } finally {
        this.linking = null
      }
    },
  },
}
</script>
