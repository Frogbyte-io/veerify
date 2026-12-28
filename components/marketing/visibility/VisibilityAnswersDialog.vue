<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-[760px]" data-testid="visibility-answers-dialog">
      <DialogHeader>
        <DialogTitle>Sampled answers</DialogTitle>
        <DialogDescription>{{ promptText }}</DialogDescription>
      </DialogHeader>

      <Select v-if="runs.length > 1" v-model="shownRunId">
        <SelectTrigger aria-label="Run" data-testid="visibility-answers-run"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="run in runs" :key="run.runId" :value="run.runId"
            >Run of {{ formatDate(run.at) }}</SelectItem
          >
        </SelectContent>
      </Select>

      <div v-if="isLoading" class="space-y-3">
        <Skeleton class="h-24 w-full" />
        <Skeleton class="h-24 w-full" />
      </div>

      <div v-else-if="error" class="flex items-center gap-2 text-sm text-destructive">
        <span>{{ error }}</span>
        <Button variant="outline" size="sm" @click="load">Retry</Button>
      </div>

      <p v-else-if="answers.length === 0" class="text-sm text-muted-foreground">
        No answers stored for this prompt in this run.
      </p>

      <div v-else class="divide-y rounded-lg border">
        <article v-for="answer in answers" :key="answer.id" class="p-3" data-testid="visibility-answer">
          <header class="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="secondary">{{ providerLabel(answer.provider) }}</Badge>
            <span class="text-muted-foreground">Sample {{ answer.sample }}</span>
            <Badge v-if="answer.status === 'failed'" variant="danger">Failed</Badge>
            <Badge v-else-if="answer.status === 'pending'" variant="muted">Pending</Badge>
            <template v-else>
              <Badge :variant="answer.brandMentioned ? 'success' : 'muted'">
                {{ answer.brandMentioned ? 'Brand mentioned' : 'Brand not mentioned' }}
              </Badge>
              <span v-if="answer.brandRank" class="text-muted-foreground">Rank #{{ answer.brandRank }}</span>
              <span v-if="sentiment(answer)" class="text-muted-foreground" data-testid="visibility-answer-sentiment"
                >Sentiment: {{ sentiment(answer) }}</span
              >
            </template>
          </header>

          <blockquote
            v-if="answer.framingQuote"
            class="mb-2 border-l-2 pl-3 text-sm text-muted-foreground"
            data-testid="visibility-answer-quote"
          >
            “{{ answer.framingQuote }}”
          </blockquote>
          <p v-if="answer.status === 'failed'" class="text-sm text-destructive">{{ answer.error }}</p>
          <!-- Plain text only: provider output is untrusted, never rendered as HTML -->
          <p v-else-if="answer.answer" class="whitespace-pre-wrap break-words text-sm">{{ answer.answer }}</p>

          <p
            v-if="answer.competitorsMentioned && answer.competitorsMentioned.length"
            class="mt-2 text-xs text-muted-foreground"
          >
            Competitors named: {{ answer.competitorsMentioned.map((c) => c.label).join(', ') }}
          </p>

          <ul v-if="answer.citations && answer.citations.length" class="mt-2 space-y-1 text-xs">
            <li v-for="citation in answer.citations" :key="citation.url">
              <a
                v-if="isHttpUrl(citation.url)"
                :href="citation.url"
                target="_blank"
                rel="noopener noreferrer"
                class="break-all text-primary hover:underline"
              >
                {{ citation.title || citation.url }}
              </a>
              <span v-else class="break-all text-muted-foreground">{{ citation.title || citation.url }}</span>
            </li>
          </ul>
        </article>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { engineLabel } from '~/lib/visibility-filters'

export default {
  name: 'VisibilityAnswersDialog',

  props: {
    open: { type: Boolean, default: false },
    projectId: { type: String, required: true },
    /** The run shown first */
    runId: { type: String, default: null },
    /** [{ runId, at }], newest first: the runs to choose from */
    runs: { type: Array, default: () => [] },
    /** Only answers of this engine */
    provider: { type: String, default: '' },
    promptId: { type: String, default: null },
    promptText: { type: String, default: '' },
  },

  emits: ['update:open'],

  data() {
    return { answers: [], isLoading: false, error: null, shownRunId: null, request: 0 }
  },

  watch: {
    open(value) {
      if (!value) return
      if (this.shownRunId === this.runId) this.load()
      else this.shownRunId = this.runId
    },
    shownRunId() {
      if (this.open) this.load()
    },
  },

  methods: {
    providerLabel(id) {
      return engineLabel(id)
    },

    /** A score, or the label of answers from before scores. */
    sentiment(answer) {
      const score = answer.sentimentScore ?? null
      if (score === null) return answer.brandSentiment
      return `${score} of 100`
    },

    formatDate(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },

    // Only http(s) links are clickable; anything else renders as text
    isHttpUrl(value) {
      try {
        const protocol = new URL(value).protocol
        return protocol === 'https:' || protocol === 'http:'
      } catch {
        return false
      }
    },

    async load() {
      if (!this.shownRunId || !this.promptId) return
      const request = ++this.request
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(
          `/api/marketing/projects/${this.projectId}/visibility/runs/${this.shownRunId}/answers`,
          { query: { promptId: this.promptId, ...(this.provider ? { provider: this.provider } : {}) } }
        )
        if (request === this.request) this.answers = response.data.answers
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Failed to load answers')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
  },
}
</script>
