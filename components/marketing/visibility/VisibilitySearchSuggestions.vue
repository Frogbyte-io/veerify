<template>
  <div class="space-y-3 bg-muted/40 px-4 py-3" data-testid="visibility-search-suggestions">
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="text-sm font-medium">What people search for on Google</p>
        <p v-if="data && data.status === 'ready'" class="text-xs text-muted-foreground">
          Questions from your Search Console searches in the 28 days to {{ formatDay(data.periodEnd) }}. Searches with
          your own name are left out.
        </p>
      </div>
      <Button size="sm" variant="ghost" aria-label="Close search suggestions" @click="$emit('close')">
        <Icon name="lucide:x" class="h-4 w-4" />
      </Button>
    </div>

    <div v-if="isLoading" class="space-y-2">
      <Skeleton v-for="n in 3" :key="n" class="h-9 w-full" />
    </div>

    <div v-else-if="error" class="flex items-center gap-2 text-sm text-destructive">
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else-if="data.status !== 'ready'" class="space-y-2 text-sm" data-testid="visibility-search-status">
      <p class="text-muted-foreground">{{ statusText }}</p>
      <Button v-if="data.status === 'not_connected'" as-child size="sm">
        <NuxtLink to="/marketing/search">Connect Search Console</NuxtLink>
      </Button>
    </div>

    <p v-else-if="!shown.length" class="text-sm text-muted-foreground" data-testid="visibility-search-empty">
      No more questions in your searches right now. New ones can show up after the next daily sync.
    </p>

    <template v-else>
      <ul class="space-y-2">
        <li
          v-for="item in shown"
          :key="item.query"
          class="flex items-start justify-between gap-2 text-sm"
          data-testid="visibility-search-suggestion"
        >
          <div class="min-w-0">
            <p>{{ item.text }}</p>
            <p class="break-words text-xs text-muted-foreground">
              {{ number(item.impressions) }} impressions for “{{ item.query }}”
            </p>
          </div>
          <div class="flex shrink-0 gap-1">
            <Button
              size="sm"
              variant="outline"
              :disabled="saving || rewording"
              :aria-label="`Add suggestion: ${item.text}`"
              @click="$emit('add', item)"
            >
              Add
            </Button>
            <Button size="sm" variant="ghost" aria-label="Dismiss suggestion" @click="dismissed.push(item.query)">
              <Icon name="lucide:x" class="h-4 w-4" />
            </Button>
          </div>
        </li>
      </ul>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          size="sm"
          variant="outline"
          class="gap-2"
          :disabled="rewording"
          data-testid="visibility-search-reword"
          @click="reword"
        >
          <Icon
            :name="rewording ? 'lucide:loader-circle' : 'lucide:sparkles'"
            :class="['h-4 w-4', rewording && 'animate-spin']"
          />
          Improve wording with AI
        </Button>
        <p class="text-xs text-muted-foreground">
          Optional. Sends these search terms, not the numbers, to your own AI provider.
        </p>
      </div>
      <p v-if="rewordError" class="text-sm text-destructive" role="alert">{{ rewordError }}</p>
    </template>
  </div>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'

export default {
  name: 'VisibilitySearchSuggestions',

  props: {
    /** `…/visibility/prompts` */
    api: { type: String, required: true },
    /** Tracked prompts: their queries are not suggested again */
    prompts: { type: Array, required: true },
    saving: { type: Boolean, default: false },
  },

  emits: ['add', 'close'],

  data() {
    return { data: null, isLoading: true, error: null, dismissed: [], rewording: false, rewordError: null }
  },

  computed: {
    shown() {
      const tracked = new Set(this.prompts.map((prompt) => prompt.sourceQuery))
      return this.data.suggestions.filter((item) => !tracked.has(item.query) && !this.dismissed.includes(item.query))
    },
    statusText() {
      return {
        unavailable: 'Search Console is not set up on this server, so there are no searches to suggest prompts from.',
        not_connected: 'Connect Google Search Console to get prompts from what people already search for.',
        no_data: 'Search Console is connected. Suggestions appear after the first sync, usually within a day or two.',
      }[this.data.status]
    },
  },

  created() {
    this.load()
  },

  methods: {
    number(value) {
      return new Intl.NumberFormat().format(value)
    },
    formatDay(day) {
      return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      })
    },

    async load() {
      this.isLoading = true
      this.error = null
      try {
        this.data = (await $fetch(`${this.api}/search-suggestions`)).data
      } catch (err) {
        this.error = apiErrorMessage(err, 'Failed to load search suggestions')
      } finally {
        this.isLoading = false
      }
    },

    async reword() {
      this.rewording = true
      this.rewordError = null
      try {
        this.data = (await $fetch(`${this.api}/search-suggestions/reword`, { method: 'POST' })).data
      } catch (err) {
        this.rewordError = apiErrorMessage(err, 'Failed to improve the wording')
      } finally {
        this.rewording = false
      }
    },
  },
}
</script>
