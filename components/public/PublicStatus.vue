<template>
  <section data-testid="public-status">
    <div v-if="isLoading" class="space-y-6">
      <Skeleton class="h-14 w-full" />
      <Skeleton v-for="n in 3" :key="n" class="h-24 w-full" />
    </div>

    <PublicStateMessage
      v-else-if="notAvailable"
      icon="lucide:activity"
      title="This project has no status page."
      data-testid="public-status-unavailable"
    />

    <PublicStateMessage
      v-else-if="error"
      icon="lucide:alert-circle"
      kind="error"
      :title="error"
      retryable
      @retry="load"
    />

    <div v-else class="space-y-8">
      <div>
        <div
          :class="['flex items-center gap-3 rounded-lg border px-4 py-3.5', overall.panel]"
          role="status"
          data-testid="public-status-overall"
          :data-state="page.overall"
        >
          <Icon :name="overall.icon" :class="['h-5 w-5 shrink-0', overall.text]" />
          <h2 class="text-lg font-semibold">{{ overallLabel }}</h2>
        </div>
        <p class="mt-2 text-xs text-muted-foreground" data-testid="public-status-updated">
          Updated {{ formatTime(page.updatedAt) }}
          <span v-if="refreshFailed" class="text-warning">· Could not refresh, trying again soon</span>
        </p>
      </div>

      <div class="divide-y rounded-lg border bg-card">
        <div
          v-for="component in page.components"
          :key="component.id"
          class="p-4"
          data-testid="public-status-component"
          :data-state="component.state"
        >
          <div class="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 class="min-w-0 break-words font-medium">{{ component.name }}</h3>
            <p class="flex items-center gap-3 text-sm">
              <span v-if="component.uptime90d !== null" class="text-muted-foreground tabular-nums">
                {{ component.uptime90d }}% uptime
              </span>
              <span :class="['font-medium', componentClass(component.state)]">{{
                componentLabels[component.state]
              }}</span>
            </p>
          </div>
          <PublicStatusBars :days="component.days" />
        </div>
      </div>

      <div>
        <h2 class="mb-3 text-lg font-semibold">Outages in the last 90 days</h2>
        <p v-if="page.incidents.length === 0" class="text-sm text-muted-foreground" data-testid="public-status-quiet">
          No outages.
        </p>
        <ul v-else class="divide-y rounded-lg border bg-card">
          <li
            v-for="incident in page.incidents"
            :key="incident.id"
            class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
            data-testid="public-status-incident"
          >
            <span class="min-w-0 break-words font-medium">{{ incident.componentName }}</span>
            <span class="text-muted-foreground">
              <time :datetime="incident.startedAt">{{ formatTime(incident.startedAt) }}</time>
              ·
              <span :class="incident.state === 'ongoing' ? 'font-medium text-destructive' : ''">{{
                incidentText(incident)
              }}</span>
            </span>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<script>
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { publicCache, publicTabRequest } from '~/lib/public-cache'
import { COMPONENT_LABELS, OVERALL_LABELS } from '~/lib/public-status'
import { formatMinutes } from '~/lib/status-monitors'

const REFRESH_MS = 60_000

const GOOD = { icon: 'lucide:circle-check', text: 'text-success', panel: 'border-success/40 bg-success/5' }
const NEUTRAL = { icon: 'lucide:circle-help', text: 'text-muted-foreground', panel: 'bg-muted/40' }
const OVERALL_LOOK = {
  operational: GOOD,
  partial_outage: {
    icon: 'lucide:triangle-alert',
    text: 'text-warning',
    panel: 'border-warning/40 bg-warning/5',
  },
  major_outage: {
    icon: 'lucide:circle-alert',
    text: 'text-destructive',
    panel: 'border-destructive/40 bg-destructive/5',
  },
  unknown: NEUTRAL,
  paused: { ...NEUTRAL, icon: 'lucide:circle-pause' },
}

/**
 * Status tab body: overall state, one uptime strip per published monitor and recent outages. Refreshes itself every
 * minute while the tab is visible. The shell (PublicProjectShell) owns header, tabs and theme.
 */
export default {
  name: 'PublicStatus',

  props: {
    orgSlug: { type: String, required: true },
    projectSlug: { type: String, required: true },
  },

  data() {
    return {
      isLoading: true,
      error: null,
      notAvailable: false,
      refreshFailed: false,
      page: null,
      loadSeq: 0,
      timer: null,
      componentLabels: COMPONENT_LABELS,
    }
  },

  computed: {
    overall() {
      return OVERALL_LOOK[this.page.overall] || NEUTRAL
    },
    overallLabel() {
      return OVERALL_LABELS[this.page.overall]
    },
    request() {
      return publicTabRequest('status', this.orgSlug, this.projectSlug)
    },
  },

  watch: {
    request() {
      this.page = null
      this.load()
    },
  },

  async mounted() {
    this.timer = setInterval(this.refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', this.refresh)
    await this.load()
  },

  beforeUnmount() {
    clearInterval(this.timer)
    document.removeEventListener('visibilitychange', this.refresh)
    this.loadSeq++
  },

  methods: {
    // Clock times, not "x ago": a visitor's clock can be off
    componentClass(state) {
      if (state === 'operational') return 'text-success'
      return state === 'down' ? 'text-destructive' : 'text-muted-foreground'
    },
    formatTime(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
    incidentText(incident) {
      if (incident.state === 'ongoing') return `down for ${formatMinutes(incident.durationMinutes)}`
      if (incident.state === 'resolved') return `resolved after ${formatMinutes(incident.durationMinutes)}`
      return 'monitoring paused during the outage'
    },

    refresh() {
      if (document.visibilityState !== 'visible' || !this.page) return
      this.load({ force: true })
    },

    async load({ force = false } = {}) {
      const seq = ++this.loadSeq
      const request = this.request
      const hit = publicCache.peek(request.key)
      if (hit) {
        this.show(hit.data)
        if (!hit.stale && !force) return
      } else if (!this.page) {
        this.error = null
        this.notAvailable = false
        this.isLoading = true
      }
      try {
        const response = await publicCache.load(request.key, request.fetcher, { force: Boolean(hit) })
        if (seq !== this.loadSeq) return
        this.show(response)
      } catch (err) {
        if (seq !== this.loadSeq) return
        const status = apiErrorStatus(err)
        // 404 / 403: Status off, nothing published any more, or the project turned private. Drop the old copy.
        if (status === 404 || status === 403) {
          publicCache.clear(request.key)
          this.page = null
          this.notAvailable = true
        } else if (this.page) {
          this.refreshFailed = true
        } else {
          this.error = apiErrorMessage(err, 'Failed to load the status page')
        }
      } finally {
        if (seq === this.loadSeq) this.isLoading = false
      }
    },

    show(response) {
      this.page = response.data
      this.error = null
      this.notAvailable = false
      this.refreshFailed = false
      this.isLoading = false
    },
  },
}
</script>
