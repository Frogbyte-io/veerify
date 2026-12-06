<template>
  <PageContainer width="narrow" data-testid="status-monitor-page">
    <PageHeader
      :title="monitor?.name || 'Monitor'"
      :description="monitor?.target || ''"
      back-to="/dashboard/status"
      back-label="Status"
    >
      <template #actions>
        <Button
          variant="outline"
          :disabled="!monitor || !canManage || monitor.paused || checking"
          data-testid="status-check-now"
          @click="checkNow"
        >
          <Icon
            :name="checking ? 'lucide:loader-2' : 'lucide:refresh-cw'"
            :class="['mr-2 h-4 w-4', checking ? 'animate-spin' : '']"
          />
          Check now
        </Button>
        <Button variant="outline" :disabled="!monitor || !canManage || busy" @click="setPaused(!monitor.paused)">
          <Icon :name="monitor?.paused ? 'lucide:play' : 'lucide:pause'" class="mr-2 h-4 w-4" />
          {{ monitor?.paused ? 'Resume' : 'Pause' }}
        </Button>
        <Button :disabled="!monitor || !canManage" @click="showForm = true">
          <Icon name="lucide:pencil" class="mr-2 h-4 w-4" />
          Edit
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="space-y-4">
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-40 w-full" />
      <Skeleton class="h-64 w-full" />
    </div>

    <Card v-else-if="error">
      <CardContent class="py-8 text-center">
        <p class="mb-3 text-sm text-destructive">{{ error }}</p>
        <div class="flex justify-center gap-2">
          <Button variant="outline" size="sm" @click="load()">
            <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
            Retry
          </Button>
          <Button as-child variant="ghost" size="sm">
            <NuxtLink to="/dashboard/status">Back to Status</NuxtLink>
          </Button>
        </div>
      </CardContent>
    </Card>

    <div v-else-if="monitor" class="space-y-6">
      <!-- Current state -->
      <Card>
        <CardContent class="grid gap-4 p-4 sm:grid-cols-4">
          <div class="space-y-1 sm:col-span-2">
            <StatusBadge :status="monitor.status" />
            <p class="text-sm">{{ monitor.lastResult?.message || 'Not checked yet' }}</p>
            <p class="text-xs text-muted-foreground">
              {{ typeLabel }} · {{ intervalLabel }}
              <template v-if="monitor.lastCheckedAt">
                · checked {{ formatRelative(monitor.lastCheckedAt, now) }}</template
              >
              <template v-if="!monitor.emailAlerts"> · no alert emails</template>
            </p>
          </div>
          <div v-for="item in uptimeStats" :key="item.label" class="sm:text-right">
            <p class="text-lg font-semibold tabular-nums">{{ formatUptime(item.value) }}</p>
            <p class="text-xs text-muted-foreground">Uptime, {{ item.label }}</p>
          </div>
        </CardContent>
      </Card>

      <!-- Open incident -->
      <div
        v-if="monitor.openIncident"
        class="flex flex-wrap items-center gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-4 text-sm"
        data-testid="status-open-incident"
      >
        <Icon name="lucide:circle-alert" class="h-5 w-5 text-red-600 dark:text-red-400" />
        <div class="min-w-0 flex-1">
          <p class="font-medium">Down for {{ formatMinutes(monitor.openIncident.durationMinutes) }}</p>
          <p class="text-muted-foreground">{{ monitor.openIncident.cause }}</p>
        </div>
        <span v-if="monitor.openIncident.acknowledgedAt" class="text-xs text-muted-foreground">
          Acknowledged{{
            monitor.openIncident.acknowledgedByName ? ` by ${monitor.openIncident.acknowledgedByName}` : ''
          }}
        </span>
        <Button v-else size="sm" variant="outline" :disabled="busy" @click="acknowledge(monitor.openIncident)">
          Acknowledge
        </Button>
      </div>

      <!-- Heartbeat URL -->
      <Card v-if="monitor.type === 'heartbeat'" data-testid="status-heartbeat">
        <CardHeader>
          <CardTitle class="text-base">Ping URL</CardTitle>
          <CardDescription>
            Call this from your job every time it finishes. Expected {{ intervalLabel.toLowerCase() }}, with
            {{ graceLabel }} of grace: the monitor goes down once that much time passes with no ping.
            <template v-if="monitor.lastHeartbeatAt">
              Last ping {{ formatRelative(monitor.lastHeartbeatAt, now) }}.</template
            >
            <template v-else> No ping received yet.</template>
          </CardDescription>
        </CardHeader>
        <CardContent class="space-y-3">
          <template v-if="monitor.heartbeatUrl">
            <div class="flex gap-2">
              <Input
                :model-value="monitor.heartbeatUrl"
                readonly
                class="font-mono text-xs"
                @focus="$event.target.select()"
              />
              <Button variant="outline" size="icon" aria-label="Copy ping URL" @click="copy(monitor.heartbeatUrl)">
                <Icon name="lucide:copy" class="h-4 w-4" />
              </Button>
            </div>
            <pre class="overflow-x-auto rounded-md bg-muted p-3 text-xs"><code>{{ curlExample }}</code></pre>
            <Button variant="ghost" size="sm" :disabled="busy" @click="showRotate = true">
              <Icon name="lucide:key-round" class="mr-2 h-4 w-4" />
              Replace URL
            </Button>
          </template>
          <p v-else class="text-sm text-muted-foreground">Project admins can see the ping URL.</p>
        </CardContent>
      </Card>

      <!-- Response time -->
      <Card v-if="latencyPoints.length > 1">
        <CardHeader>
          <CardTitle class="text-base">Response time</CardTitle>
          <CardDescription>Hourly average, last 7 days</CardDescription>
        </CardHeader>
        <CardContent>
          <svg
            viewBox="0 0 600 160"
            class="h-40 w-full"
            role="img"
            :aria-label="`Average response time between ${latencyMin} and ${latencyMax} ms`"
          >
            <line
              v-for="tick in latencyTicks"
              :key="tick.value"
              x1="40"
              x2="600"
              :y1="tick.y"
              :y2="tick.y"
              class="stroke-border"
              stroke-width="1"
            />
            <text
              v-for="tick in latencyTicks"
              :key="`t${tick.value}`"
              x="34"
              :y="tick.y + 4"
              text-anchor="end"
              class="fill-muted-foreground text-[10px]"
            >
              {{ tick.value }}
            </text>
            <path :d="latencyArea" class="fill-primary/10" />
            <path :d="latencyLine" fill="none" class="stroke-primary" stroke-width="1.5" stroke-linejoin="round" />
            <circle
              v-for="point in latencyDots"
              :key="point.t"
              :cx="point.x"
              :cy="point.y"
              r="2"
              class="fill-primary"
            />
          </svg>
          <p class="text-xs text-muted-foreground">Milliseconds. Gaps are hours without a measured response.</p>
        </CardContent>
      </Card>

      <!-- 90 days -->
      <Card>
        <CardHeader>
          <CardTitle class="text-base">Last 90 days</CardTitle>
        </CardHeader>
        <CardContent>
          <StatusUptimeBars :days="monitor.days" />
          <div class="mt-1 flex justify-between text-xs text-muted-foreground">
            <span>90 days ago</span>
            <span>Today</span>
          </div>
        </CardContent>
      </Card>

      <!-- Incidents -->
      <Card>
        <CardHeader>
          <CardTitle class="text-base">Incidents</CardTitle>
        </CardHeader>
        <CardContent>
          <p v-if="monitor.incidents.length === 0" class="text-sm text-muted-foreground">
            No incidents in the last 90 days.
          </p>
          <ul v-else class="divide-y text-sm">
            <li
              v-for="incident in monitor.incidents"
              :key="incident.id"
              class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2"
            >
              <span class="tabular-nums text-muted-foreground">{{ formatDate(incident.startedAt) }}</span>
              <span class="min-w-0 flex-1">{{ incident.cause }}</span>
              <span class="text-muted-foreground">
                <template v-if="!incident.resolvedAt">Ongoing, {{ formatMinutes(incident.durationMinutes) }}</template>
                <template v-else-if="incident.resolution === 'paused'"
                  >Closed by pausing after {{ formatMinutes(incident.durationMinutes) }}</template
                >
                <template v-else>{{ formatMinutes(incident.durationMinutes) }}</template>
              </span>
            </li>
          </ul>
        </CardContent>
      </Card>

      <!-- Recent checks -->
      <Card>
        <CardHeader>
          <CardTitle class="text-base">Recent checks</CardTitle>
        </CardHeader>
        <CardContent>
          <p v-if="monitor.recentChecks.length === 0" class="text-sm text-muted-foreground">No checks yet.</p>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-xs text-muted-foreground">
                  <th class="pb-2 pr-3 font-medium">Time</th>
                  <th class="pb-2 pr-3 font-medium">Result</th>
                  <th class="pb-2 pr-3 text-right font-medium">Time taken</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                <tr v-for="check in monitor.recentChecks" :key="check.checkedAt">
                  <td class="whitespace-nowrap py-1.5 pr-3 tabular-nums text-muted-foreground">
                    {{ formatDate(check.checkedAt) }}
                  </td>
                  <td class="py-1.5 pr-3">
                    <span
                      :class="['mr-2 inline-block h-2 w-2 rounded-full', check.ok ? 'bg-emerald-500' : 'bg-red-500']"
                    />
                    {{ check.message }}
                  </td>
                  <td class="whitespace-nowrap py-1.5 text-right tabular-nums">
                    {{ check.latencyMs !== null ? `${check.latencyMs} ms` : '–' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <div v-if="canManage" class="flex justify-end">
        <Button variant="ghost" class="text-destructive hover:text-destructive" @click="showDelete = true">
          <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
          Delete monitor
        </Button>
      </div>
    </div>

    <StatusMonitorDialog
      v-if="projectId && monitor"
      v-model:open="showForm"
      :project-id="projectId"
      :monitor="monitor"
      @saved="onSaved"
    />

    <Dialog :open="showDelete" @update:open="showDelete = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete monitor</DialogTitle>
          <DialogDescription
            >Delete "{{ monitor?.name }}" with its history and incidents? No alert is sent.</DialogDescription
          >
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDelete = false">Cancel</Button>
          <Button variant="destructive" :disabled="busy" @click="deleteMonitor">Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="showRotate" @update:open="showRotate = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Replace ping URL</DialogTitle>
          <DialogDescription>
            The current URL stops working at once. Pings from jobs that still use it are refused until you update them.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showRotate = false">Cancel</Button>
          <Button :disabled="busy" @click="rotateToken">Replace URL</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'
import {
  HEARTBEAT_INTERVAL_OPTIONS,
  formatMinutes,
  formatRelative,
  formatUptime,
  monitorTypeOption,
} from '~/lib/status-monitors'

const REFRESH_MS = 30_000
const CHART = { left: 40, right: 600, top: 8, bottom: 152 }

export default {
  name: 'StatusMonitorPage',

  data() {
    return {
      isLoading: true,
      error: null,
      projectId: null,
      monitor: null,
      canManage: false,
      checking: false,
      busy: false,
      showForm: false,
      showDelete: false,
      showRotate: false,
      now: Date.now(),
      timer: null,
    }
  },

  computed: {
    monitorId() {
      return String(this.$route.params.id || '')
    },
    typeLabel() {
      return monitorTypeOption(this.monitor?.type)?.label || this.monitor?.type || ''
    },
    intervalLabel() {
      const option = HEARTBEAT_INTERVAL_OPTIONS.find((o) => o.value === this.monitor?.intervalSeconds)
      return option ? option.label : `Every ${this.monitor?.intervalSeconds} s`
    },
    graceLabel() {
      return formatMinutes((this.monitor?.config?.graceSeconds ?? 300) / 60)
    },
    uptimeStats() {
      return [
        { label: '24 h', value: this.monitor?.uptime24h },
        { label: '30 days', value: this.monitor?.uptime30d },
      ]
    },
    curlExample() {
      return `# at the end of your job\ncurl -fsS --retry 3 ${this.monitor?.heartbeatUrl} > /dev/null`
    },
    latencyPoints() {
      return (this.monitor?.hourly || []).filter((h) => h.avgLatencyMs !== null)
    },
    latencyMax() {
      return Math.max(1, ...this.latencyPoints.map((p) => p.avgLatencyMs))
    },
    latencyMin() {
      return Math.min(...this.latencyPoints.map((p) => p.avgLatencyMs))
    },
    latencyScaleMax() {
      const raw = this.latencyMax
      const step = raw > 2000 ? 1000 : raw > 500 ? 250 : raw > 100 ? 50 : 10
      return Math.ceil(raw / step) * step
    },
    latencyTicks() {
      const max = this.latencyScaleMax
      return [0, max / 2, max].map((value) => ({ value: Math.round(value), y: this.yFor(value) }))
    },
    latencyCoords() {
      const hours = this.monitor?.hourly || []
      if (!hours.length) return []
      const start = new Date(hours[0].hour).getTime()
      const end = Math.max(start + 1, new Date(hours[hours.length - 1].hour).getTime())
      return this.latencyPoints.map((p) => ({
        t: new Date(p.hour).getTime(),
        x: CHART.left + ((new Date(p.hour).getTime() - start) / (end - start)) * (CHART.right - CHART.left),
        y: this.yFor(p.avgLatencyMs),
      }))
    },
    /** Runs of points without a missing hour between them: the chart does not draw across a gap. */
    latencySegments() {
      const maxGap = Math.max(3_600_000, (this.monitor?.intervalSeconds || 0) * 1000) * 1.5
      const segments = []
      for (const coord of this.latencyCoords) {
        const current = segments[segments.length - 1]
        if (current && coord.t - current[current.length - 1].t <= maxGap) current.push(coord)
        else segments.push([coord])
      }
      return segments
    },
    /** Points with no neighbour on either side draw no line, so they get a dot. */
    latencyDots() {
      return this.latencySegments.filter((seg) => seg.length === 1).map((seg) => seg[0])
    },
    latencyLine() {
      return this.latencySegments
        .map((seg) => seg.map((c, i) => `${i ? 'L' : 'M'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' '))
        .join(' ')
    },
    latencyArea() {
      return this.latencySegments
        .filter((seg) => seg.length > 1)
        .map((seg) => {
          const line = seg.map((c, i) => `${i ? 'L' : 'M'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
          return `${line} L${seg[seg.length - 1].x.toFixed(1)},${CHART.bottom} L${seg[0].x.toFixed(1)},${CHART.bottom} Z`
        })
        .join(' ')
    },
  },

  watch: {
    monitorId() {
      this.load()
    },
  },

  created() {
    useHead({ title: 'Monitor · Status' })
  },

  async mounted() {
    // Started first, so leaving during the first load still clears it (refresh waits for the project).
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') this.refresh()
    }, REFRESH_MS)
    window.addEventListener('veerify:active-project-changed', this.onProjectChanged)
    await this.load()
  },

  beforeUnmount() {
    window.removeEventListener('veerify:active-project-changed', this.onProjectChanged)
    if (this.timer) clearInterval(this.timer)
  },

  methods: {
    formatMinutes,
    formatRelative,
    formatUptime,
    yFor(value) {
      return CHART.bottom - (value / this.latencyScaleMax) * (CHART.bottom - CHART.top)
    },
    formatDate(value) {
      return new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    },
    url(path = '') {
      return `/api/status/projects/${encodeURIComponent(this.projectId)}/monitors/${encodeURIComponent(this.monitorId)}${path}`
    },
    async load() {
      this.isLoading = true
      this.error = null
      try {
        // Alert links carry `?project=<id>`, so they open while another project is active (the API checks access).
        const wanted = typeof this.$route.query.project === 'string' ? this.$route.query.project : ''
        const context = wanted ? null : await loadActiveProject()
        if (!wanted && !context?.project) {
          this.error = 'Status works in a project. Create one under Workspace settings first.'
          return
        }
        this.projectId = wanted || context.project.id
        await this.fetchMonitor()
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the monitor')
      } finally {
        this.isLoading = false
      }
    },
    async fetchMonitor() {
      const key = `${this.projectId}/${this.monitorId}`
      const response = await $fetch(this.url())
      // A late answer for a monitor the page has since left must not replace the one on screen.
      if (key !== `${this.projectId}/${this.monitorId}`) return
      this.monitor = response.data
      this.canManage = Boolean(response.data?.canManage)
      this.now = Date.now()
    },
    async refresh() {
      if (!this.projectId || this.error) return
      try {
        await this.fetchMonitor()
      } catch {
        // The next refresh tries again; the page keeps what it has.
      }
    },
    async checkNow() {
      this.checking = true
      try {
        const response = await $fetch(this.url('/check'), { method: 'POST' })
        const result = response?.data?.result
        if (result?.ok) toast.success(result.message)
        else toast.error(result?.message || 'Check failed')
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not run the check'))
      } finally {
        this.checking = false
      }
    },
    async setPaused(paused) {
      this.busy = true
      try {
        await $fetch(this.url(), { method: 'PATCH', body: { paused } })
        toast.success(paused ? 'Monitor paused' : 'Monitor resumed')
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not update the monitor'))
      } finally {
        this.busy = false
      }
    },
    async acknowledge(incident) {
      this.busy = true
      try {
        await $fetch(
          `/api/status/projects/${encodeURIComponent(this.projectId)}/incidents/${encodeURIComponent(incident.id)}/acknowledge`,
          { method: 'POST' }
        )
        toast.success('Acknowledged. Discord reminders stop for this incident.')
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not acknowledge the incident'))
      } finally {
        this.busy = false
      }
    },
    /** The monitor belongs to the previous project: go back to the new project's list. */
    onProjectChanged() {
      navigateTo('/dashboard/status')
    },
    async rotateToken() {
      this.busy = true
      try {
        await $fetch(this.url('/heartbeat-token'), { method: 'POST' })
        this.showRotate = false
        toast.success('New ping URL created. Update your job; the old URL no longer works.')
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not replace the URL'))
      } finally {
        this.busy = false
      }
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text)
        toast.success('Copied')
      } catch {
        toast.error('Could not copy. Select the URL and copy it yourself.')
      }
    },
    async onSaved() {
      toast.success('Monitor saved')
      await this.refresh()
    },
    async deleteMonitor() {
      this.busy = true
      try {
        await $fetch(this.url(), { method: 'DELETE' })
        toast.success('Monitor deleted')
        await navigateTo('/dashboard/status')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the monitor'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
