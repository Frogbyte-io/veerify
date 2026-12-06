<template>
  <PageContainer data-testid="status-page">
    <PageHeader title="Status" description="Know when a site, mail server or provider goes down">
      <template #actions>
        <label
          v-if="!isAll"
          class="flex items-center gap-2 text-sm text-muted-foreground"
          :class="{ 'opacity-50': !ready }"
          data-testid="status-email-toggle"
        >
          <Switch
            :model-value="subscribed"
            :disabled="!ready || savingSubscription"
            aria-label="Email me status alerts"
            @update:model-value="setSubscribed"
          />
          Email me alerts
        </label>
        <!-- Settings belong to one project, so All projects has no Settings link -->
        <Button v-if="!isAll" variant="outline" size="icon" as-child>
          <NuxtLink to="/dashboard/status/settings" data-testid="status-settings-link" title="Status settings">
            <Icon name="lucide:settings" class="h-4 w-4" />
            <span class="sr-only">Status settings</span>
          </NuxtLink>
        </Button>
        <DropdownMenu v-if="isAll && manageableProjects.length > 1">
          <DropdownMenuTrigger as-child>
            <Button :disabled="!ready" data-testid="status-add-monitor">
              <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
              Add monitor
              <Icon name="lucide:chevron-down" class="ml-2 h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              v-for="item in manageableProjects"
              :key="item.id"
              :data-testid="`status-add-monitor-${item.id}`"
              @click="openCreate(item.id)"
            >
              <ProjectTag :project="scopeProjectOf(item.id) || item" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          v-else
          :disabled="!ready || (isAll ? manageableProjects.length === 0 : !canManage)"
          data-testid="status-add-monitor"
          @click="openCreate(isAll ? manageableProjects[0]?.id : undefined)"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          Add monitor
        </Button>
      </template>
    </PageHeader>

    <ProjectScopeChips
      v-if="showChips"
      v-model="selectedIds"
      :projects="scopeProjectList"
      page="status"
      module="statusEnabled"
      :counts="chipCounts"
      class="mb-4"
      @update:model-value="onSelectionChange"
    />

    <div v-if="isLoading" class="space-y-4">
      <Skeleton class="h-16 w-full" />
      <Skeleton v-for="n in 4" :key="n" class="h-[72px] w-full" />
    </div>

    <div v-else-if="noProject" class="rounded-lg border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
      Status works in a project. Create one under Workspace settings first.
    </div>

    <div
      v-else-if="disabledMessage !== null"
      class="space-y-4 rounded-lg border bg-card px-4 py-10 text-center"
      data-testid="status-disabled"
    >
      <div class="mx-auto flex size-10 items-center justify-center rounded-lg bg-muted">
        <Icon name="lucide:activity" class="h-5 w-5 text-muted-foreground" />
      </div>
      <div class="space-y-1">
        <p class="font-medium">{{ isAll ? 'Status is off in every project' : 'Status is switched off' }}</p>
        <p class="mx-auto max-w-md text-sm text-muted-foreground">
          <template v-if="isAll"
            >Pick a project in the switcher and switch it on under Project settings, Tools.</template
          >
          <template v-else>
            {{ isAdmin ? 'Switch it on under Project settings, Tools.' : 'Project admins can switch Status on.' }}
          </template>
        </p>
      </div>
      <Button v-if="isAdmin && !isAll" as-child variant="outline">
        <NuxtLink to="/project/settings?tab=tools">Project settings: Tools</NuxtLink>
      </Button>
    </div>

    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-8 text-center">
      <p class="mb-3 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="project ? reload() : bootstrap()">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Retry
      </Button>
    </div>

    <div
      v-else-if="!isAll && monitors.length === 0"
      class="space-y-4 rounded-lg border bg-card px-4 py-12 text-center"
      data-testid="status-empty"
    >
      <div class="mx-auto flex size-10 items-center justify-center rounded-lg bg-muted">
        <Icon name="lucide:activity" class="h-5 w-5 text-muted-foreground" />
      </div>
      <div class="space-y-1">
        <p class="font-medium">No monitors yet</p>
        <p class="mx-auto max-w-md text-sm text-muted-foreground">
          Add a website, a mail server, a provider's status page or a heartbeat for a scheduled job. Alerts go to
          members who turn on emails and to the project's Discord webhooks.
        </p>
      </div>
      <Button v-if="canManage" @click="openCreate()">Add your first monitor</Button>
      <p v-else class="text-sm text-muted-foreground">Project admins can add monitors.</p>
    </div>

    <div v-else class="space-y-5">
      <!-- Summary + open incidents (All projects with no monitor yet shows only the project cards) -->
      <div
        v-if="monitors.length"
        :class="[
          'flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border p-4',
          downMonitors.length ? 'border-destructive/40 bg-destructive/5' : 'bg-card',
        ]"
        data-testid="status-summary"
      >
        <p class="flex items-center gap-2 font-medium">
          <Icon
            :name="downMonitors.length ? 'lucide:circle-alert' : 'lucide:circle-check'"
            :class="['h-4 w-4', downMonitors.length ? 'text-destructive' : 'text-success']"
          />
          {{ summaryText }}
        </p>
        <p class="text-sm text-muted-foreground">
          {{ counts.up }} up · {{ counts.down }} down · {{ counts.paused }} paused
          <span v-if="counts.pending"> · {{ counts.pending }} checking</span>
        </p>
        <p v-if="canManage && !isAll" class="text-sm text-muted-foreground sm:ml-auto">
          Discord alerts:
          <NuxtLink to="/project/settings?tab=integrations" class="underline"
            >pick the monitor events on a webhook</NuxtLink
          >
        </p>
      </div>

      <div
        v-if="openIncidents.length"
        class="divide-y overflow-hidden rounded-lg border border-destructive/30 bg-card"
        data-testid="status-open-incidents"
      >
        <div
          v-for="item in openIncidents"
          :key="item.incident.id"
          class="flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
        >
          <StatusBadge status="down" />
          <ProjectTag
            v-if="isAll && scopeProjectOf(item.monitor.projectId)"
            :project="scopeProjectOf(item.monitor.projectId)"
          />
          <NuxtLink :to="monitorLink(item.monitor)" class="font-medium hover:underline">
            {{ item.monitor.name }}
          </NuxtLink>
          <span class="min-w-0 flex-1 text-muted-foreground">
            {{ item.incident.cause }} · down for {{ formatMinutes(item.incident.durationMinutes) }}
          </span>
          <span v-if="item.incident.acknowledgedAt" class="text-xs text-muted-foreground">
            Acknowledged{{ item.incident.acknowledgedByName ? ` by ${item.incident.acknowledgedByName}` : '' }}
          </span>
          <Button
            v-else
            size="sm"
            variant="outline"
            :disabled="busyId === item.incident.id"
            :data-testid="`status-ack-${item.incident.id}`"
            @click="acknowledge(item.incident, item.monitor)"
          >
            Acknowledge
          </Button>
        </div>
      </div>

      <!-- Monitor list: one panel per project in All projects -->
      <div
        v-for="group in groups"
        :key="group.id"
        class="overflow-hidden rounded-lg border bg-card"
        :data-testid="isAll ? `status-group-${group.id}` : undefined"
      >
        <div v-if="isAll" class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-3">
          <ProjectTag v-if="group.project" :project="group.project" />
          <span class="text-xs text-muted-foreground">
            <template v-if="group.monitors.length">
              {{ group.counts.up }} up · {{ group.counts.down }} down · {{ group.counts.paused }} paused
              <span v-if="group.counts.pending"> · {{ group.counts.pending }} checking</span>
            </template>
            <template v-else>No monitors yet</template>
          </span>
          <Button
            v-if="group.canManage"
            variant="ghost"
            size="sm"
            class="ml-auto h-7"
            :data-testid="`status-group-add-${group.id}`"
            @click="openCreate(group.id)"
          >
            <Icon name="lucide:plus" class="mr-1 h-3.5 w-3.5" />
            Add
          </Button>
        </div>
        <div v-if="group.monitors.length" class="divide-y">
          <div
            v-for="monitor in group.monitors"
            :key="monitor.id"
            class="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_5rem_2.5rem] lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_5rem_9.5rem]"
            :data-testid="`status-monitor-${monitor.id}`"
          >
            <div class="flex min-w-0 items-center gap-3">
              <StatusBadge :status="monitor.status" />
              <div class="min-w-0">
                <NuxtLink :to="monitorLink(monitor)" class="block truncate text-sm font-medium hover:underline">
                  {{ monitor.name }}
                </NuxtLink>
                <p class="truncate text-xs text-muted-foreground">
                  <Icon :name="typeIcon(monitor.type)" class="mr-1 inline h-3 w-3 align-[-2px]" />
                  {{ monitor.target }}
                  <span v-if="monitor.lastResult"> · {{ monitor.lastResult.message }}</span>
                </p>
              </div>
            </div>
            <div class="col-span-2 row-start-2 md:col-span-1 md:row-start-auto">
              <StatusUptimeBars :days="monitor.days" />
            </div>
            <div class="hidden text-right md:block">
              <p class="text-sm font-medium tabular-nums">{{ formatUptime(monitor.uptime24h) }}</p>
              <p class="text-xs text-muted-foreground">24 h</p>
            </div>
            <div class="flex items-center justify-end gap-1">
              <span class="hidden text-xs text-muted-foreground lg:inline" :title="monitor.lastCheckedAt || ''">
                {{ monitor.paused ? 'Paused' : formatRelative(monitor.lastCheckedAt, now) }}
              </span>
              <DropdownMenu v-if="canManageMonitor(monitor)">
                <DropdownMenuTrigger as-child>
                  <Button variant="ghost" size="icon" class="h-8 w-8" :aria-label="`Actions for ${monitor.name}`">
                    <Icon
                      :name="busyId === monitor.id ? 'lucide:loader-2' : 'lucide:ellipsis'"
                      :class="['h-4 w-4', busyId === monitor.id ? 'animate-spin' : '']"
                    />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem :disabled="monitor.paused" @click="checkNow(monitor)">
                    <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
                    Check now
                  </DropdownMenuItem>
                  <DropdownMenuItem @click="openEdit(monitor)">
                    <Icon name="lucide:pencil" class="mr-2 h-4 w-4" />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem @click="setPaused(monitor, !monitor.paused)">
                    <Icon :name="monitor.paused ? 'lucide:play' : 'lucide:pause'" class="mr-2 h-4 w-4" />
                    {{ monitor.paused ? 'Resume' : 'Pause' }}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem class="text-destructive focus:text-destructive" @click="openDelete(monitor)">
                    <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </div>
      <p v-if="refreshError" class="text-sm text-destructive">{{ refreshError }}</p>
    </div>

    <StatusMonitorDialog
      v-if="formProjectId"
      v-model:open="showForm"
      :project-id="formProjectId"
      :monitor="editing"
      @saved="onSaved"
    />

    <Dialog :open="showDelete" @update:open="showDelete = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete monitor</DialogTitle>
          <DialogDescription>
            Delete "{{ deleting?.name }}" with its history and incidents? No alert is sent.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDelete = false">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="isDeleting"
            data-testid="status-delete-confirm"
            @click="confirmDelete"
          >
            <Icon v-if="isDeleting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import {
  findScopeProject,
  isAllProjects,
  parseProjectFilter,
  projectFilterParam,
  readRememberedProjectFilter,
  scopeProjects,
  scopeProjectsWithModule,
} from '~/lib/project-scope'
import { formatMinutes, formatRelative, formatUptime, monitorTypeOption } from '~/lib/status-monitors'

function countByStatus(monitors) {
  const counts = { up: 0, down: 0, paused: 0, pending: 0 }
  for (const m of monitors) counts[m.status] = (counts[m.status] || 0) + 1
  return counts
}

const REFRESH_MS = 30_000

export default {
  name: 'StatusPage',

  data() {
    return {
      isLoading: true,
      ignoreProjectEvent: false,
      // Increases with every list request; only the latest response is applied.
      listRequest: 0,
      noProject: false,
      isAll: false,
      context: null,
      project: null,
      // All projects: chip selection (empty = every project) and the projects in view from the combined endpoint
      selectedIds: [],
      combinedProjects: [],
      combinedCounts: {},
      disabledMessage: null,
      error: null,
      refreshError: null,
      monitors: [],
      canManage: false,
      subscribed: false,
      savingSubscription: false,
      busyId: null,
      showForm: false,
      formProjectId: null,
      editing: null,
      showDelete: false,
      deleting: null,
      isDeleting: false,
      now: Date.now(),
      timer: null,
    }
  },

  computed: {
    ready() {
      return !this.isLoading && !!this.project && this.disabledMessage === null && !this.error
    },
    scopeProjectList() {
      return scopeProjects(this.context)
    },
    showChips() {
      return this.isAll && !this.isLoading && !this.noProject && this.disabledMessage === null
    },
    chipCounts() {
      return this.isAll ? this.combinedCounts : null
    },
    manageableProjects() {
      return this.isAll ? this.combinedProjects.filter((p) => p.canManage) : []
    },
    /** One group per project in view (All projects; projects with a monitor down first), else a single group. */
    groups() {
      if (!this.isAll) return [{ id: this.project?.id || 'project', monitors: this.monitors }]
      const groups = this.combinedProjects.map((p) => {
        const monitors = this.monitors.filter((m) => m.projectId === p.id)
        return {
          id: p.id,
          project: this.scopeProjectOf(p.id) || p,
          canManage: p.canManage,
          monitors,
          counts: countByStatus(monitors),
        }
      })
      return groups.sort((a, b) => Number(b.counts.down > 0) - Number(a.counts.down > 0))
    },
    isAdmin() {
      return this.project?.role === 'admin'
    },
    downMonitors() {
      return this.monitors.filter((m) => m.status === 'down')
    },
    counts() {
      return countByStatus(this.monitors)
    },
    summaryText() {
      const down = this.downMonitors.length
      if (down > 0) return down === 1 ? '1 monitor is down' : `${down} monitors are down`
      const { up = 0, paused = 0, pending = 0 } = this.counts
      if (up === this.monitors.length) return 'All monitors are up'
      if (up === 0 && pending === 0) return 'All monitors are paused'
      const parts = [`${up} up`]
      if (pending) parts.push(`${pending} waiting for a first check`)
      if (paused) parts.push(`${paused} paused`)
      return `No monitor is down: ${parts.join(', ')}`
    },
    openIncidents() {
      return this.monitors.filter((m) => m.openIncident).map((m) => ({ monitor: m, incident: m.openIncident }))
    },
  },

  created() {
    useHead({ title: 'Status' })
  },

  async mounted() {
    window.addEventListener('veerify:active-project-changed', this.onProjectChanged)
    document.addEventListener('visibilitychange', this.onVisibility)
    // Started first, so leaving during the first load still clears it (refresh waits until the page is ready).
    this.timer = setInterval(this.tick, REFRESH_MS)
    await this.bootstrap()
  },

  beforeUnmount() {
    window.removeEventListener('veerify:active-project-changed', this.onProjectChanged)
    document.removeEventListener('visibilitychange', this.onVisibility)
    if (this.timer) clearInterval(this.timer)
  },

  methods: {
    formatMinutes,
    formatRelative,
    formatUptime,
    typeIcon(type) {
      return monitorTypeOption(type)?.icon || 'lucide:activity'
    },
    base(projectId = this.project.id) {
      return `/api/status/projects/${encodeURIComponent(projectId)}`
    },
    projectIdOf(monitor) {
      return monitor.projectId || this.project.id
    },
    scopeProjectOf(projectId) {
      return findScopeProject(this.context, projectId)
    },
    canManageMonitor(monitor) {
      if (!this.isAll) return this.canManage
      return this.combinedProjects.some((p) => p.id === monitor.projectId && p.canManage)
    },
    /** Detail links carry the project in All projects, so they open without switching. */
    monitorLink(monitor) {
      return this.isAll
        ? `/dashboard/status/${monitor.id}?project=${encodeURIComponent(monitor.projectId)}`
        : `/dashboard/status/${monitor.id}`
    },
    initialSelection(context) {
      const selectable = scopeProjectsWithModule(context, 'statusEnabled')
      const valid = (ids) => ids.filter((id) => selectable.some((p) => p.id === id))
      const fromUrl = valid(parseProjectFilter(this.$route.query.projects))
      if (fromUrl.length > 0) return fromUrl
      return valid(readRememberedProjectFilter('status', (context.projects ?? [])[0]?.organizationId))
    },
    async onSelectionChange(ids) {
      if (!this.isAll) return
      this.selectedIds = ids
      await this.load()
    },
    listUrl() {
      return this.isAll ? '/api/status/combined' : `/api/status/projects/${this.project.id}/monitors`
    },
    listQuery() {
      return this.isAll ? { projects: projectFilterParam(this.selectedIds) } : undefined
    },
    /** Identifies the list a response belongs to, so a late answer for another project or selection is dropped. */
    listKey() {
      return this.isAll ? `all:${this.selectedIds.join(',')}` : `project:${this.project?.id}`
    },
    reload() {
      return this.load()
    },
    async bootstrap() {
      this.isLoading = true
      this.error = null
      this.disabledMessage = null
      this.noProject = false
      this.isAll = false
      try {
        let context = await loadActiveProject()
        // Alert emails link here with `?project=<id>` (to turn alerts off for that project): switch to it.
        // The query stays until the switch succeeded, so Retry after a failure still switches.
        const wanted = typeof this.$route.query.project === 'string' ? this.$route.query.project : ''
        if (wanted) {
          if (wanted !== context?.project?.id || context?.scope === 'all') {
            await $fetch('/api/projects/active', { method: 'POST', body: { projectId: wanted } })
            clearDashboardBootstrapCache()
            // Refreshes the sidebar; this page loads the new project itself below, within this same load.
            this.ignoreProjectEvent = true
            try {
              window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: { projectId: wanted } }))
            } finally {
              this.ignoreProjectEvent = false
            }
            context = await loadActiveProject({ force: true })
          }
          await this.$router.replace({ query: { ...this.$route.query, project: undefined } })
        }
        if (!context) {
          this.noProject = true
          this.project = null
          return
        }
        this.context = context
        this.project = context.project
        this.isAll = isAllProjects(context)
        if (this.isAll) {
          this.selectedIds = this.initialSelection(context)
          if (scopeProjectsWithModule(context, 'statusEnabled').length === 0) {
            this.disabledMessage = ''
            return
          }
        }
        await this.load({ initial: true })
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the project')
      } finally {
        this.isLoading = false
      }
    },
    async load({ initial = false } = {}) {
      if (!this.project) return
      if (!initial) this.isLoading = true
      this.error = null
      this.refreshError = null
      const key = this.listKey()
      const request = ++this.listRequest
      try {
        const response = await $fetch(this.listUrl(), { query: this.listQuery() })
        if (this.listKey() !== key || request !== this.listRequest) return
        this.apply(response.data)
      } catch (err) {
        if (this.listKey() !== key || request !== this.listRequest) return
        if (apiErrorStatus(err) === 403 && /not enabled/i.test(apiErrorMessage(err, ''))) {
          this.disabledMessage = apiErrorMessage(err, '')
        } else {
          this.error = apiErrorMessage(err, 'Could not load monitors')
        }
      } finally {
        if (!initial) this.isLoading = false
      }
    },
    apply(data) {
      this.monitors = data.monitors || []
      this.canManage = Boolean(data.canManage)
      this.subscribed = Boolean(data.subscribed)
      this.combinedProjects = data.projects || []
      this.combinedCounts = data.counts || {}
      this.now = Date.now()
    },
    /** Background refresh: keeps the list, shows a quiet error. */
    async refresh() {
      if (!this.ready) return
      const key = this.listKey()
      const request = ++this.listRequest
      try {
        const response = await $fetch(this.listUrl(), { query: this.listQuery() })
        if (this.listKey() !== key || request !== this.listRequest) return
        this.apply(response.data)
        this.refreshError = null
      } catch (err) {
        if (this.listKey() === key && request === this.listRequest)
          this.refreshError = apiErrorMessage(err, 'Could not refresh. Retrying in 30 seconds')
      }
    },
    tick() {
      if (document.visibilityState === 'visible') this.refresh()
    },
    onVisibility() {
      if (document.visibilityState === 'visible') this.refresh()
    },
    async onProjectChanged() {
      if (this.ignoreProjectEvent) return
      this.monitors = []
      await this.bootstrap()
    },
    openCreate(projectId) {
      const id = projectId || (this.isAll ? null : this.project?.id)
      if (!id) return
      this.editing = null
      this.formProjectId = id
      this.showForm = true
    },
    openEdit(monitor) {
      this.editing = monitor
      this.formProjectId = this.projectIdOf(monitor)
      this.showForm = true
    },
    async onSaved(monitor) {
      toast.success(this.editing ? 'Monitor saved' : 'Monitor added. The first check runs within a minute.')
      if (monitor && !this.editing && monitor.type === 'heartbeat') {
        await navigateTo(this.monitorLink({ ...monitor, projectId: this.formProjectId }))
        return
      }
      await this.refresh()
    },
    async setSubscribed(value) {
      this.savingSubscription = true
      const previous = this.subscribed
      this.subscribed = value
      try {
        await $fetch(`${this.base()}/subscription`, { method: 'PUT', body: { subscribed: value } })
        toast.success(value ? 'You will get an email when a monitor goes down' : 'Status emails turned off')
      } catch (err) {
        this.subscribed = previous
        toast.error(apiErrorMessage(err, 'Could not change your email setting'))
      } finally {
        this.savingSubscription = false
      }
    },
    async checkNow(monitor) {
      this.busyId = monitor.id
      try {
        const response = await $fetch(`${this.base(this.projectIdOf(monitor))}/monitors/${monitor.id}/check`, {
          method: 'POST',
        })
        const result = response?.data?.result
        if (result?.ok) toast.success(`${monitor.name}: ${result.message}`)
        else toast.error(`${monitor.name}: ${result?.message || 'Check failed'}`)
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not run the check'))
      } finally {
        this.busyId = null
      }
    },
    async setPaused(monitor, paused) {
      this.busyId = monitor.id
      try {
        await $fetch(`${this.base(this.projectIdOf(monitor))}/monitors/${monitor.id}`, {
          method: 'PATCH',
          body: { paused },
        })
        toast.success(paused ? `${monitor.name} paused` : `${monitor.name} resumed`)
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not update the monitor'))
      } finally {
        this.busyId = null
      }
    },
    openDelete(monitor) {
      this.deleting = monitor
      this.showDelete = true
    },
    async confirmDelete() {
      if (!this.deleting) return
      this.isDeleting = true
      try {
        await $fetch(`${this.base(this.projectIdOf(this.deleting))}/monitors/${this.deleting.id}`, { method: 'DELETE' })
        this.monitors = this.monitors.filter((m) => m.id !== this.deleting.id)
        this.showDelete = false
        toast.success('Monitor deleted')
        // Supersedes a refresh that started before the delete (it would bring the monitor back) and updates counts.
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the monitor'))
      } finally {
        this.isDeleting = false
      }
    },
    async acknowledge(incident, monitor) {
      this.busyId = incident.id
      try {
        await $fetch(`${this.base(this.projectIdOf(monitor))}/incidents/${incident.id}/acknowledge`, { method: 'POST' })
        toast.success('Acknowledged. Discord reminders stop for this incident.')
        await this.refresh()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not acknowledge the incident'))
      } finally {
        this.busyId = null
      }
    },
  },
}
</script>
