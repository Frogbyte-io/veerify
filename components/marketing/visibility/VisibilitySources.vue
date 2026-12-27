<template>
  <SettingsSection
    title="Sources"
    description="The sites AI engines cite in these answers. Gaps are the best places to get mentioned."
    data-testid="visibility-sources"
  >
    <div v-if="isLoading && !data" class="space-y-2 p-4">
      <Skeleton class="h-8 w-64" />
      <Skeleton v-for="n in 4" :key="n" class="h-10 w-full" />
    </div>

    <div v-else-if="error" class="flex items-center gap-2 px-4 py-3 text-sm text-destructive">
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <Tabs
      v-else-if="data"
      v-model="tab"
      class="gap-0 transition-opacity"
      :class="isLoading && 'opacity-60'"
      :aria-busy="isLoading"
    >
      <div class="border-b px-4 py-3">
        <TabsList class="max-w-full overflow-x-auto">
          <TabsTrigger
            v-for="item in tabs"
            :key="item.id"
            :value="item.id"
            :data-testid="`visibility-sources-${item.id}`"
          >
            {{ item.label }}
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent v-for="list in lists" :key="list.id" :value="list.id" class="mt-0">
        <p class="border-b px-4 py-2.5 text-[13px] text-muted-foreground">{{ list.intro }}</p>
        <p v-if="!list.rows.length" class="px-4 py-3 text-sm text-muted-foreground">{{ list.empty }}</p>
        <ul v-else class="divide-y">
          <li
            v-for="row in list.shown"
            :key="row.url || row.domain"
            class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4"
            :data-testid="`visibility-source-row-${list.id}`"
          >
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-2 text-sm">
                <a
                  v-if="row.url"
                  :href="row.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="break-all font-medium hover:underline"
                  >{{ shortUrl(row.url) }}</a
                >
                <span v-else class="break-all font-medium">{{ row.domain }}</span>
                <Badge :variant="typeVariant(row.type)">{{ typeLabel(row) }}</Badge>
              </div>
              <p v-if="row.title" class="truncate text-xs text-muted-foreground">{{ row.title }}</p>
              <p v-if="row.competitors" class="text-xs text-muted-foreground">
                Named instead of you: {{ row.competitors.map((item) => `${item.label} (${item.answers})`).join(', ') }}
              </p>
              <p class="text-xs text-muted-foreground">
                {{ row.providers.map(engineLabel).join(', ') }}
              </p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2 text-sm">
              <span class="tabular-nums" :title="`Cited in ${row.answers} of ${data.answers} answers`">
                {{ row.answers }} {{ row.answers === 1 ? 'answer' : 'answers' }}
                <span class="text-muted-foreground">({{ percent(row.share) }})</span>
              </span>
              <Popover>
                <PopoverTrigger as-child>
                  <Button size="sm" variant="ghost" data-testid="visibility-source-prompts">
                    {{ row.promptIds.length }} {{ row.promptIds.length === 1 ? 'prompt' : 'prompts' }}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" class="max-h-72 w-80 overflow-y-auto p-1">
                  <button
                    v-for="id in row.promptIds"
                    :key="id"
                    type="button"
                    class="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                    @click="$emit('select-prompt', id)"
                  >
                    {{ promptText(id) }}
                  </button>
                </PopoverContent>
              </Popover>
              <Button v-if="row.action" as-child size="sm" variant="outline">
                <NuxtLink :to="actionLink(row.action)" data-testid="visibility-source-action">
                  {{ row.action.kind === 'launch' ? 'Open in launch kit' : 'See mentions' }}
                </NuxtLink>
              </Button>
            </div>
          </li>
        </ul>
        <div v-if="list.rows.length > list.shown.length" class="border-t px-4 py-2">
          <Button size="sm" variant="ghost" @click="limit += 50">Show more</Button>
        </div>
        <p v-else-if="list.total > list.rows.length" class="border-t px-4 py-2 text-xs text-muted-foreground">
          The first {{ list.rows.length }} of {{ list.total }}.
        </p>

        <template v-if="list.id === 'own'">
          <p class="border-y px-4 py-2.5 text-[13px] text-muted-foreground">
            Prompts where the answers cite a competitor's site and not yours.
          </p>
          <p v-if="!data.own.competitorPrompts.length" class="px-4 py-3 text-sm text-muted-foreground">None.</p>
          <ul v-else class="divide-y">
            <li
              v-for="entry in data.own.competitorPrompts"
              :key="entry.promptId"
              class="space-y-1 px-4 py-3 text-sm"
              data-testid="visibility-competitor-prompt"
            >
              <button type="button" class="text-left hover:underline" @click="$emit('select-prompt', entry.promptId)">
                {{ promptText(entry.promptId) }}
              </button>
              <p v-for="page in entry.pages" :key="page.url" class="text-xs text-muted-foreground">
                {{ page.competitor }}:
                <a :href="page.url" target="_blank" rel="noopener noreferrer" class="break-all hover:underline">{{
                  shortUrl(page.url)
                }}</a>
                ({{ page.answers }})
              </p>
            </li>
          </ul>
        </template>
      </TabsContent>
    </Tabs>
  </SettingsSection>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { engineLabel } from '~/lib/visibility-filters'

const TYPES = {
  own: { label: 'Your site', variant: 'success' },
  competitor: { label: 'Competitor', variant: 'warning' },
  ugc: { label: 'Community or reviews', variant: 'info' },
  editorial: { label: 'Editorial', variant: 'info' },
  reference: { label: 'Reference', variant: 'muted' },
  other: { label: 'Other', variant: 'muted' },
}
const PAGE = 25

export default {
  name: 'VisibilitySources',

  props: {
    projectId: { type: String, required: true },
    /** Filters as the API takes them (`visibilityApiQuery`) */
    query: { type: Object, required: true },
    /** Changes when the results above were loaded again */
    version: { type: Number, required: true },
  },

  emits: ['select-prompt'],

  data() {
    return { data: null, isLoading: false, error: null, request: 0, tab: 'gaps', limit: PAGE }
  },

  computed: {
    tabs() {
      const totals = this.data.totals
      return [
        { id: 'gaps', label: `Gaps (${totals.gaps})` },
        { id: 'domains', label: `Domains (${totals.domains})` },
        { id: 'pages', label: `URLs (${totals.pages})` },
        { id: 'own', label: 'Your site' },
      ]
    },
    lists() {
      const data = this.data
      const none = 'No sources were cited in these answers.'
      const lists = [
        {
          id: 'gaps',
          rows: data.gaps,
          total: data.totals.gaps,
          intro: `Cited when a competitor is named and you are not (${data.gapAnswers} of ${data.answers} answers). Sources that come back often and for many prompts are first.`,
          empty: data.competitorCount
            ? 'No gaps: no answer with sources names a competitor without naming you.'
            : 'Add competitors in Marketing settings to see where they are named and you are not.',
        },
        {
          id: 'domains',
          rows: data.domains,
          total: data.totals.domains,
          intro: 'Every site cited, with the share of answers that cite it.',
          empty: none,
        },
        {
          id: 'pages',
          rows: data.pages,
          total: data.totals.pages,
          intro: 'Every page cited. Google Gemini names only the site, so its sources are under Domains.',
          empty: none,
        },
        {
          id: 'own',
          rows: data.own.pages.length ? data.own.pages : data.own.domains,
          total: data.totals.ownPages,
          intro: 'Your own pages that AI engines cite.',
          empty: 'None of your own pages are cited in these answers.',
        },
      ]
      return lists.map((list) => ({ ...list, shown: list.rows.slice(0, this.limit) }))
    },
  },

  watch: {
    version: {
      immediate: true,
      handler() {
        this.load()
      },
    },
    projectId() {
      this.data = null
    },
    tab() {
      this.limit = PAGE
    },
  },

  methods: {
    engineLabel,
    percent(share) {
      return share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`
    },
    typeVariant(type) {
      return TYPES[type].variant
    },
    typeLabel(row) {
      return row.competitor || TYPES[row.type].label
    },
    shortUrl(url) {
      return url.replace(/^https:\/\//, '')
    },
    promptText(id) {
      return this.data.prompts.find((prompt) => prompt.id === id)?.text ?? ''
    },
    actionLink(action) {
      return action.kind === 'launch'
        ? { path: '/marketing/launch', query: { item: action.id } }
        : { path: '/marketing/mentions', query: { source: action.source } }
    },

    async load() {
      const request = ++this.request
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(`/api/marketing/projects/${this.projectId}/visibility/sources`, {
          query: this.query,
        })
        if (request === this.request) this.data = response.data
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Failed to load sources')
      } finally {
        if (request === this.request) this.isLoading = false
      }
    },
  },
}
</script>
