<template>
  <PageContainer data-testid="marketing-mentions-page">
    <PageHeader
      title="Mentions"
      description="Posts on Hacker News, Reddit and Bluesky that name your brand, your competitors or the problem you solve."
    />

    <MarketingProjectLoader @change="onProjectChange" @error="onPickerError" />

    <template v-if="!pickerError">
      <!-- Waiting for the project or the first page of mentions -->
      <div v-if="!pickerReady || isInitialLoading" class="space-y-3" data-testid="mentions-loading">
        <Skeleton class="h-9 w-80" />
        <Skeleton v-for="n in 4" :key="n" class="h-24 w-full" />
      </div>

      <!-- No project -->
      <MarketingNotice v-else-if="!project" title="No project yet">
        Marketing works on a project. Create one, then switch Marketing on for it.
        <template #actions>
          <Button as-child variant="outline">
            <NuxtLink to="/workspace">Go to workspace settings</NuxtLink>
          </Button>
        </template>
      </MarketingNotice>

      <!-- Marketing off -->
      <MarketingDisabled v-else-if="forbidden" :project="project" :message="forbiddenMessage" />

      <!-- Initial error (no data to show yet) -->
      <MarketingLoadError
        v-else-if="error && !hasLoaded"
        data-testid="mentions-error"
        title="Failed to load mentions"
        :message="error"
        @retry="reload()"
      />

      <!-- Not verified -->
      <Empty v-else-if="site && !site.verified" class="border" data-testid="mentions-not-verified">
        <EmptyHeader class="max-w-md">
          <EmptyMedia variant="icon">
            <Icon name="lucide:shield-check" class="h-5 w-5 text-muted-foreground" />
          </EmptyMedia>
          <EmptyTitle class="text-[15px] font-semibold">Verify your site to start monitoring</EmptyTitle>
          <EmptyDescription> Mentions are only collected for sites you have proven you own. </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button as-child variant="outline">
            <NuxtLink :to="settingsLink">Open Marketing settings</NuxtLink>
          </Button>
        </EmptyContent>
      </Empty>

      <!-- No terms -->
      <Empty v-else-if="site && site.termCount === 0" class="border" data-testid="mentions-no-terms">
        <EmptyHeader class="max-w-md">
          <EmptyMedia variant="icon">
            <Icon name="lucide:tags" class="h-5 w-5 text-muted-foreground" />
          </EmptyMedia>
          <EmptyTitle class="text-[15px] font-semibold">Add brand names, competitors or keywords</EmptyTitle>
          <EmptyDescription>
            Mentions are matched against the terms you configure. None are set up yet.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button as-child variant="outline">
            <NuxtLink :to="settingsLink">Open Marketing settings</NuxtLink>
          </Button>
        </EmptyContent>
      </Empty>

      <template v-else-if="project">
        <!-- Filters -->
        <div class="flex flex-wrap items-center gap-2" data-testid="mentions-filters">
          <Button
            v-for="option in statusOptions"
            :key="option.value"
            size="sm"
            :variant="status === option.value ? 'default' : 'outline'"
            :data-testid="`mentions-status-${option.value}`"
            @click="setStatus(option.value)"
          >
            {{ option.label }}
            <span class="ml-1.5 text-xs opacity-80">{{ counts[option.value] }}</span>
          </Button>

          <div class="ml-auto flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="outline" size="sm" data-testid="mentions-kind-filter">
                  <Icon name="lucide:filter" class="mr-1.5 h-4 w-4" />
                  {{ kindLabel }}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup :model-value="kind" @update:model-value="setKind">
                  <DropdownMenuRadioItem v-for="option in kindOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="outline" size="sm" data-testid="mentions-source-filter">
                  <Icon name="lucide:globe" class="mr-1.5 h-4 w-4" />
                  {{ sourceLabel }}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup :model-value="source" @update:model-value="setSource">
                  <DropdownMenuRadioItem v-for="option in sourceOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <MarketingExportButton
              :project-id="project.id"
              :items="[{ name: 'mentions', label: 'Mentions' }]"
              :query="filterQuery()"
              size="sm"
            />
          </div>
        </div>

        <!-- New mentions arrived (realtime) -->
        <div
          v-if="newArrivals > 0 && status === 'new'"
          class="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-2 text-sm"
          role="status"
          data-testid="mentions-new-banner"
        >
          <span>{{ newArrivals }} new {{ newArrivals === 1 ? 'mention' : 'mentions' }}</span>
          <Button size="sm" variant="outline" data-testid="mentions-new-refresh" @click="refreshNew">
            <Icon name="lucide:refresh-cw" class="mr-1.5 h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        <!-- Bulk actions -->
        <div
          v-if="!isLoading && items.length > 0"
          class="flex flex-wrap items-center gap-2 text-sm"
          data-testid="mentions-bulk-bar"
        >
          <label class="inline-flex items-center gap-2 text-muted-foreground">
            <input
              type="checkbox"
              class="h-4 w-4 rounded border-input accent-primary"
              :checked="allSelected"
              aria-label="Select all mentions on this page"
              @change="toggleAll"
            />
            {{ selected.length > 0 ? `${selected.length} selected` : 'Select all' }}
          </label>
          <template v-if="selected.length > 0">
            <Button variant="outline" size="sm" :disabled="bulkBusy" @click="bulkUpdate('seen')">
              <Icon name="lucide:check" class="mr-1.5 h-4 w-4" />
              Mark seen
            </Button>
            <Button variant="outline" size="sm" :disabled="bulkBusy" @click="bulkUpdate('dismissed')">
              <Icon name="lucide:x" class="mr-1.5 h-4 w-4" />
              Dismiss
            </Button>
          </template>
        </div>

        <!-- List -->
        <div v-if="isLoading" class="space-y-3" data-testid="mentions-list-loading">
          <Skeleton v-for="n in 4" :key="n" class="h-24 w-full" />
        </div>

        <MarketingLoadError
          v-else-if="error"
          data-testid="mentions-error"
          title="Failed to load mentions"
          :message="error"
          @retry="reload()"
        />

        <Empty v-else-if="items.length === 0" class="border md:p-10" data-testid="mentions-empty">
          <EmptyDescription>{{ emptyMessage }}</EmptyDescription>
        </Empty>

        <ul v-else class="divide-y overflow-hidden rounded-lg border bg-card" data-testid="mentions-list">
          <MentionItem
            v-for="item in items"
            :key="item.id"
            :mention="item"
            :selected="selected.includes(item.id)"
            :busy="busyIds.includes(item.id)"
            :can-escalate="canEscalate"
            @toggle="toggleSelected"
            @status="updateOne"
            @escalate="escalateOne"
          />
        </ul>

        <div v-if="!isLoading && nextCursor" class="flex flex-col items-center gap-2">
          <p v-if="loadMoreError" class="text-sm text-destructive">{{ loadMoreError }}</p>
          <Button variant="outline" :disabled="isLoadingMore" data-testid="mentions-load-more" @click="loadMore">
            <Icon v-if="isLoadingMore" name="lucide:loader-circle" class="mr-2 h-4 w-4 animate-spin" />
            {{ loadMoreError ? 'Retry' : 'Load more' }}
          </Button>
        </div>

        <MentionSourceStatus
          :sources="sources"
          :is-loading="sourcesLoading"
          :error="sourcesError"
          @retry="loadSources"
        />
      </template>
    </template>
  </PageContainer>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { toast } from 'vue-sonner'

const KIND_LABELS = {
  all: 'All kinds',
  mention: 'Brand mentions',
  competitor: 'Competitors',
  opportunity: 'Opportunities',
}
const SOURCE_LABELS = { all: 'All sources', hackernews: 'Hacker News', reddit: 'Reddit', bluesky: 'Bluesky' }

export default {
  name: 'MarketingMentionsPage',

  created() {
    useHead({ title: 'Mentions · Marketing' })
  },

  data() {
    return {
      pickerReady: false,
      project: null,
      isLoading: false,
      hasLoaded: false,
      pickerError: false,
      forbiddenMessage: '',
      error: null,
      forbidden: false,
      site: null,
      canEscalate: false,
      newArrivals: 0,
      unsubscribeMentions: null,
      unregisterReconnectHook: null,
      items: [],
      counts: { new: 0, seen: 0, dismissed: 0, escalated: 0 },
      nextCursor: null,
      status: 'new',
      // `?kind=opportunity` (from a recommendation) and `?source=reddit` (from AI visibility) start with that filter
      kind: ['mention', 'competitor', 'opportunity'].includes(this.$route.query.kind) ? this.$route.query.kind : 'all',
      source: Object.hasOwn(SOURCE_LABELS, this.$route.query.source) ? this.$route.query.source : 'all',
      selected: [],
      busyIds: [],
      bulkBusy: false,
      isLoadingMore: false,
      loadMoreError: null,
      sources: [],
      sourcesLoading: false,
      sourcesError: null,
      requestToken: 0,
      sourcesToken: 0,
      statusOptions: [
        { value: 'new', label: 'New' },
        { value: 'seen', label: 'Seen' },
        { value: 'dismissed', label: 'Dismissed' },
        { value: 'escalated', label: 'Escalated' },
      ],
      kindOptions: Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label })),
      sourceOptions: Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label })),
    }
  },

  computed: {
    basePath() {
      return `/api/marketing/projects/${this.project?.id}/mentions`
    },
    settingsLink() {
      return { path: '/marketing/settings' }
    },
    kindLabel() {
      return KIND_LABELS[this.kind]
    },
    sourceLabel() {
      return SOURCE_LABELS[this.source]
    },
    isInitialLoading() {
      return this.isLoading && !this.hasLoaded
    },
    allSelected() {
      return this.items.length > 0 && this.items.every((item) => this.selected.includes(item.id))
    },
    emptyMessage() {
      const filtered = this.kind !== 'all' || this.source !== 'all'
      if (this.status === 'new' && !filtered) return 'No new mentions. New posts are checked about every 15 minutes.'
      return 'No mentions match these filters.'
    },
  },

  mounted() {
    if (import.meta.client && this.$realtime?.onReconnect) {
      this.unregisterReconnectHook = this.$realtime.onReconnect(this.handleRealtimeReconnect)
    }
  },

  beforeUnmount() {
    this.stopListening()
    if (this.unregisterReconnectHook) this.unregisterReconnectHook()
    this.unregisterReconnectHook = null
  },

  methods: {
    stopListening() {
      if (this.unsubscribeMentions) this.unsubscribeMentions()
      this.unsubscribeMentions = null
    },

    // Envelopes carry ids and a count only; the list is refetched through the authorized endpoint.
    startListening() {
      this.stopListening()
      if (!import.meta.client || !this.project?.id || !this.$realtime) return
      const projectId = this.project.id
      this.unsubscribeMentions = this.$realtime.subscribe(`project:${projectId}`, {
        onEvent: (envelope) => {
          if (envelope.type !== 'marketing.mentions.new' || envelope.projectId !== projectId) return
          if (this.project?.id !== projectId) return
          this.newArrivals += Number.isInteger(envelope.count) && envelope.count > 0 ? envelope.count : 1
        },
        onSubscribeError: (reason) => {
          console.warn(`Could not subscribe to mention updates: ${reason}`)
        },
      })
    },

    // Events published during a reconnect gap are lost, so prompt a refetch.
    handleRealtimeReconnect() {
      if (!this.project) return
      this.newArrivals = Math.max(this.newArrivals, 1)
    },

    async refreshNew() {
      this.newArrivals = 0
      await this.reload()
    },

    async escalateOne(id) {
      this.busyIds = [...this.busyIds, id]
      try {
        const response = await $fetch(`${this.basePath}/${id}/escalate`, { method: 'POST' })
        toast.success(response.data.alreadyEscalated ? 'Already escalated' : 'Escalated to inbox')
        await this.reload()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Failed to escalate mention'))
      } finally {
        this.busyIds = this.busyIds.filter((x) => x !== id)
      }
    },

    onPickerError() {
      this.stopListening()
      this.newArrivals = 0
      this.requestToken++
      this.project = null
      this.pickerError = true
      this.pickerReady = true
      this.isLoading = false
    },

    async onProjectChange(project) {
      this.pickerReady = true
      this.pickerError = false
      this.project = project
      this.newArrivals = 0
      this.canEscalate = false
      this.stopListening()
      this.selected = []
      this.items = []
      this.nextCursor = null
      this.site = null
      this.hasLoaded = false
      this.forbidden = false
      this.error = null
      this.sources = []
      this.sourcesError = null
      this.sourcesLoading = false
      this.requestToken++
      if (!project) {
        this.isLoading = false
        return
      }
      this.startListening()
      await Promise.all([this.reload(), this.loadSources()])
    },

    filterQuery() {
      const query = { status: this.status }
      if (this.kind !== 'all') query.kind = this.kind
      if (this.source !== 'all') query.source = this.source
      return query
    },

    listQuery(cursor) {
      const query = { ...this.filterQuery(), limit: 25 }
      if (cursor) query.cursor = cursor
      return query
    },

    async reload() {
      if (!this.project) return
      const token = ++this.requestToken
      this.isLoading = true
      this.error = null
      this.forbidden = false
      this.loadMoreError = null
      if (this.status === 'new') this.newArrivals = 0
      try {
        const response = await $fetch(this.basePath, { query: this.listQuery() })
        if (token !== this.requestToken) return
        this.items = response.data.items
        this.counts = response.data.counts
        this.nextCursor = response.data.nextCursor
        this.site = response.data.site
        this.canEscalate = response.data.canEscalate === true
        this.selected = []
        this.hasLoaded = true
      } catch (err) {
        if (token !== this.requestToken) return
        if (apiErrorStatus(err) === 403) {
          this.forbidden = true
          this.forbiddenMessage = apiErrorMessage(err, '')
        } else {
          this.error = apiErrorMessage(err, 'Failed to load mentions')
        }
      } finally {
        if (token === this.requestToken) this.isLoading = false
      }
    },

    async loadMore() {
      if (!this.nextCursor || this.isLoadingMore) return
      const token = this.requestToken
      this.isLoadingMore = true
      this.loadMoreError = null
      try {
        const response = await $fetch(this.basePath, { query: this.listQuery(this.nextCursor) })
        if (token !== this.requestToken) return
        const known = new Set(this.items.map((item) => item.id))
        this.items = [...this.items, ...response.data.items.filter((item) => !known.has(item.id))]
        this.nextCursor = response.data.nextCursor
        this.counts = response.data.counts
      } catch (err) {
        if (token !== this.requestToken) return
        this.loadMoreError = apiErrorMessage(err, 'Failed to load more mentions')
      } finally {
        this.isLoadingMore = false
      }
    },

    async loadSources() {
      if (!this.project) return
      const projectId = this.project.id
      const token = ++this.sourcesToken
      this.sourcesLoading = true
      this.sourcesError = null
      try {
        const response = await $fetch(`${this.basePath}/sources`)
        if (this.project?.id !== projectId || token !== this.sourcesToken) return
        this.sources = response.data.sources
      } catch (err) {
        if (this.project?.id !== projectId || token !== this.sourcesToken) return
        // Marketing-off is already explained by the list state.
        if (apiErrorStatus(err) !== 403) {
          this.sourcesError = apiErrorMessage(err, 'Failed to load source status')
        }
      } finally {
        if (this.project?.id === projectId && token === this.sourcesToken) this.sourcesLoading = false
      }
    },

    setStatus(value) {
      if (this.status === value) return
      this.status = value
      this.reload()
    },

    setKind(value) {
      this.kind = value || 'all'
      this.dropQuery('kind')
      this.reload()
    },

    setSource(value) {
      this.source = value || 'all'
      this.dropQuery('source')
      this.reload()
    },

    /** The address no longer says what the filter shows. */
    dropQuery(name) {
      if (!(name in this.$route.query)) return
      const { [name]: _dropped, ...query } = this.$route.query
      this.$router.replace({ query }).catch(() => {})
    },

    toggleSelected(id) {
      this.selected = this.selected.includes(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id]
    },

    toggleAll() {
      this.selected = this.allSelected ? [] : this.items.map((item) => item.id)
    },

    // Keeps the list and counts consistent after a status change without a refetch.
    applyStatus(ids, status) {
      const idSet = new Set(ids)
      const counts = { ...this.counts }
      for (const item of this.items) {
        if (idSet.has(item.id) && item.status !== status) {
          counts[item.status] = Math.max(0, counts[item.status] - 1)
          counts[status] += 1
        }
      }
      this.counts = counts
      this.items = this.items.filter((item) => !idSet.has(item.id) || status === this.status)
      this.items.forEach((item) => {
        if (idSet.has(item.id)) item.status = status
      })
      this.selected = this.selected.filter((id) => !idSet.has(id))
      // The visible page may now be empty while more rows exist on the server.
      if (this.items.length === 0 && this.nextCursor) this.reload()
    },

    async updateOne(id, status) {
      this.busyIds = [...this.busyIds, id]
      try {
        await $fetch(`${this.basePath}/${id}`, { method: 'PATCH', body: { status } })
        this.applyStatus([id], status)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Failed to update mention'))
      } finally {
        this.busyIds = this.busyIds.filter((x) => x !== id)
      }
    },

    async bulkUpdate(status) {
      const ids = [...this.selected]
      if (ids.length === 0) return
      this.bulkBusy = true
      try {
        await $fetch(`${this.basePath}/bulk`, { method: 'POST', body: { ids, status } })
        this.applyStatus(ids, status)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Failed to update mentions'))
      } finally {
        this.bulkBusy = false
      }
    },
  },
}
</script>
