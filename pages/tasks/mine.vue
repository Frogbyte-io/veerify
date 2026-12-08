<template>
  <PageContainer width="full" data-testid="my-tasks-page">
    <PageHeader title="My tasks" description="Tasks from every project you can open, and your personal tasks">
      <template #actions>
        <Button data-testid="my-tasks-new" @click="showCreate = true">
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New personal task
        </Button>
      </template>
    </PageHeader>

    <div class="flex min-w-0 flex-col gap-4">
      <TaskViewTabs
        scope="mine"
        :views="taskViews"
        :active-view="activeTaskView"
        :state="filters"
        :changed="viewChanged(filters)"
        @select="selectTaskView"
        @reset="resetTaskView"
        @saved="onTaskViewSaved"
        @deleted="onTaskViewDeleted"
        @stale="loadTaskViews({ quiet: true })"
      />
      <div class="flex flex-wrap items-center gap-2" data-testid="my-tasks-filters">
        <select
          :value="filters.assignee"
          :class="selectClass"
          aria-label="Assignee"
          data-testid="my-tasks-filter-assignee"
          @change="setFilter('assignee', $event.target.value)"
        >
          <option value="me">Assigned to me</option>
          <option value="anyone">Anyone</option>
          <option value="none">Unassigned</option>
        </select>
        <select
          :value="filters.project"
          :class="selectClass"
          aria-label="Project"
          data-testid="my-tasks-filter-project"
          @change="setFilter('project', $event.target.value)"
        >
          <option value="">All projects</option>
          <option value="personal">Personal</option>
          <option v-if="filters.project && filters.project !== 'personal' && !projectChoice" :value="filters.project">
            Unknown project
          </option>
          <option v-for="option in projects" :key="option.id" :value="option.id">{{ projectLabel(option) }}</option>
        </select>
        <select
          :value="filters.status"
          :class="selectClass"
          aria-label="Status"
          data-testid="my-tasks-filter-status"
          @change="setFilter('status', $event.target.value)"
        >
          <option value="">Any status</option>
          <option v-for="option in statuses" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <select
          :value="filters.type"
          :class="selectClass"
          aria-label="Type"
          data-testid="my-tasks-filter-type"
          @change="setFilter('type', $event.target.value)"
        >
          <option value="">All types</option>
          <option v-for="option in types" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <select
          :value="filters.group"
          :class="selectClass"
          aria-label="Group by"
          data-testid="my-tasks-group"
          @change="setFilter('group', $event.target.value)"
        >
          <option value="project">Group by project</option>
          <option value="status">Group by status</option>
        </select>
        <p v-if="refreshError || moreError" class="text-sm text-destructive">{{ refreshError || moreError }}</p>
      </div>

      <div v-if="loading" class="space-y-3">
        <Skeleton v-for="n in 3" :key="n" class="h-32 w-full rounded-xl" />
      </div>
      <Card v-else-if="error" data-testid="my-tasks-error">
        <CardContent class="py-8 text-center">
          <p class="mb-3 text-sm text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load()">Retry</Button>
        </CardContent>
      </Card>
      <Card v-else-if="!groups.length">
        <CardContent class="py-10 text-center text-sm text-muted-foreground" data-testid="my-tasks-empty">
          {{ emptyText }}
        </CardContent>
      </Card>
      <template v-else>
        <TaskGroupedList :groups="groups" :projects="projects" :show-project="filters.group === 'status'" />
        <div v-if="hasMore" class="flex justify-center">
          <Button variant="outline" :disabled="loadingMore" data-testid="my-tasks-more" @click="loadMore">
            Load more
          </Button>
        </div>
      </template>
    </div>

    <TaskQuickCreateDialog v-model:open="showCreate" project-id="personal" @created="onCreated" />
  </PageContainer>
</template>

<script>
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage } from '~/lib/api-error'
import { setPageCommands, clearPageCommands } from '~/lib/command-palette'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { TASK_STATUSES, TASK_STATUS_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'
import taskViewsMixin from '~/lib/task-views-mixin'
import { subscribeTaskChannels } from '~/lib/tasks-realtime'
import {
  appendTasks,
  groupTasksByProject,
  groupTasksByStatus,
  isQuickCreateKey,
  myTaskListParams,
  parseMyTaskFilters,
  projectLabelAmong,
  rereadTaskPages,
} from '~/lib/tasks-view'

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * My tasks: every task the user can open in all their workspaces (projects with Tasks on) plus their personal
 * tasks, starting with the ones assigned to them. Filters live in the URL (on top of an open saved view); pages
 * load 100 at a time.
 */
export default {
  name: 'MyTasksPage',
  mixins: [taskViewsMixin],
  data() {
    return {
      filters: parseMyTaskFilters(this.$route.query),
      tasks: [],
      projects: [],
      hasMore: false,
      loading: true,
      loadingMore: false,
      error: null,
      refreshError: null,
      // Kept apart from refreshError: a Load more that works says nothing about a failed refresh.
      moreError: null,
      // A refresh asked for while the first page loads runs once it is in (that answer may predate the change).
      refreshQueued: false,
      request: 0,
      userId: null,
      showCreate: false,
      unsubscribe: null,
      subscribedKey: '',
      unregisterReconnect: null,
      // Set on unmount: a late answer (the session) must not subscribe anything.
      left: false,
      // Set once the first load starts: URL changes before that are read by it.
      started: false,
      selectClass: SELECT_CLASS,
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
    }
  },
  computed: {
    groups() {
      return this.filters.group === 'status'
        ? groupTasksByStatus(this.tasks)
        : groupTasksByProject(this.tasks, this.projects)
    },
    projectChoice() {
      return this.projects.find((option) => option.id === this.filters.project) || null
    },
    emptyText() {
      return this.filters.assignee === 'me' && !this.filters.project && !this.filters.status && !this.filters.type
        ? 'Nothing assigned to you, and no personal tasks yet. Press N to add one.'
        : 'No tasks match these filters.'
    },
  },
  watch: {
    '$route.query'() {
      this.syncViewState()
    },
  },
  created() {
    useHead({ title: 'My tasks' })
  },
  async mounted() {
    document.addEventListener('keydown', this.onKeydown)
    // The palette's New personal task opens this page's quick-create, like N.
    setPageCommands(this, {
      handlers: { 'tasks.new-personal': { run: () => (this.showCreate = true), shortcut: ['N'] } },
    })
    if (this.$realtime?.onReconnect) this.unregisterReconnect = this.$realtime.onReconnect(() => this.refresh())
    $fetch('/api/auth/session')
      .then((session) => {
        if (this.left) return
        this.userId = session?.data?.user?.id || null
        this.startRealtime()
      })
      .catch(() => {})
    if (this.activeViewId) await this.followViewWorkspace()
    if (this.left) return
    window.addEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
    const views = this.loadTaskViews()
    // A view named in the URL: its filters decide the first load.
    if (this.activeViewId) {
      await views
      if (this.left) return
    }
    // The URL watcher waits for `started`: the URL may have changed while the view's workspace was looked up (a
    // tab picked, the view cleared), so the first load reads the URL as it is now, not as the page opened.
    this.filters = this.viewStateFromRoute()
    this.started = true
    await this.load()
  },
  beforeUnmount() {
    this.left = true
    this.request++
    document.removeEventListener('keydown', this.onKeydown)
    clearPageCommands(this)
    window.removeEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
    this.stopRealtime()
    if (this.unregisterReconnect) this.unregisterReconnect()
  },
  methods: {
    /**
     * Applies a filter now and records it in the URL. The URL watcher catches up later, so a second change made
     * before it does still starts from this one (and the watcher then finds nothing new).
     */
    setFilter(name, value) {
      const next = { ...this.filters, [name]: value }
      if (JSON.stringify(next) === JSON.stringify(this.filters)) return
      this.filters = next
      this.writeViewState(next)
      // Grouping is only how the list is shown.
      if (name !== 'group') this.load()
    },

    taskViewTarget() {
      return { scope: 'mine' }
    },

    /** My tasks views belong to the active workspace: another one brings its own tabs. */
    onWorkspaceChanged() {
      this.loadTaskViews({ quiet: true, replace: true })
    },

    /**
     * A link to a My tasks view of another of the user's workspaces switches to that workspace first, so the view
     * is among the tabs. An unknown view is left to the tabs load, which drops it.
     */
    async followViewWorkspace() {
      const viewId = this.activeViewId
      try {
        const [response, context] = await Promise.all([
          $fetch(`/api/tasks/views/${encodeURIComponent(viewId)}`),
          loadActiveProject(),
        ])
        const organizationId = response?.data?.scope === 'mine' ? response.data.organizationId : ''
        // Left, or another tab picked meanwhile: the link no longer asks for that workspace.
        if (!organizationId || organizationId === context?.organization?.id) return
        if (this.left || this.activeViewId !== viewId) return
        await $fetch('/api/organizations/active', { method: 'POST', body: { organizationId } })
        clearDashboardBootstrapCache()
        window.dispatchEvent(new CustomEvent('veerify:active-project-changed', { detail: { organizationId } }))
      } catch {
        // The tabs load decides: a view it does not list is dropped from the URL.
      }
    },

    /** Filters from the URL on top of the open view; reloads unless only the grouping changed. */
    syncViewState() {
      if (this.$route.path !== '/tasks/mine' || !this.started) return
      const next = this.viewStateFromRoute()
      if (JSON.stringify(next) === JSON.stringify(this.filters)) return
      const reload = JSON.stringify({ ...next, group: '' }) !== JSON.stringify({ ...this.filters, group: '' })
      this.filters = next
      if (reload) this.load()
    },

    projectLabel(option) {
      return projectLabelAmong(option, this.projects)
    },

    /** First page for the current filters; older answers still in flight are dropped. */
    async load() {
      const request = ++this.request
      this.loading = true
      this.loadingMore = false
      this.error = null
      this.moreError = null
      try {
        const response = await $fetch('/api/tasks/mine', { query: myTaskListParams(this.filters, 0) })
        if (request !== this.request) return
        this.apply(response.data)
        // The list is fresh again, so an earlier refresh failure no longer applies.
        this.refreshError = null
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load your tasks')
      } finally {
        if (request === this.request) {
          this.loading = false
          if (this.refreshQueued) {
            this.refreshQueued = false
            if (!this.error) this.refresh()
          }
        }
      }
    },

    async loadMore() {
      const request = this.request
      this.loadingMore = true
      try {
        const response = await $fetch('/api/tasks/mine', {
          query: myTaskListParams(this.filters, this.tasks.length),
        })
        if (request !== this.request) return
        this.tasks = appendTasks(this.tasks, response.data.tasks || [])
        this.hasMore = Boolean(response.data.hasMore)
        this.moreError = null
      } catch (err) {
        if (request === this.request) this.moreError = apiErrorMessage(err, 'Could not load more tasks')
      } finally {
        if (request === this.request) this.loadingMore = false
      }
    },

    /** Realtime: re-read everything shown so far, quietly; the list stays on errors. */
    async refresh() {
      if (this.loading) {
        this.refreshQueued = true
        return
      }
      const request = ++this.request
      // Load more waits: its rows would be replaced by this refresh's answer.
      this.loadingMore = true
      try {
        const data = await rereadTaskPages(
          (offset, limit) =>
            $fetch('/api/tasks/mine', {
              query: { ...myTaskListParams(this.filters, offset), limit: String(limit) },
            }).then((response) => response.data),
          this.tasks.length,
          100
        )
        if (request !== this.request) return
        this.apply(data)
        this.refreshError = null
        this.moreError = null
      } catch (err) {
        if (request === this.request) this.refreshError = apiErrorMessage(err, 'Could not refresh your tasks')
      } finally {
        if (request === this.request) this.loadingMore = false
      }
    },

    apply(data) {
      this.tasks = data?.tasks || []
      this.projects = data?.projects || []
      this.hasMore = Boolean(data?.hasMore)
      this.startRealtime()
    },

    startRealtime() {
      if (!import.meta.client) return
      const ids = this.projects.map((option) => option.id)
      const key = `${this.userId || ''}|${ids.join(',')}`
      if (key === this.subscribedKey) return
      this.stopRealtime()
      this.subscribedKey = key
      this.unsubscribe = subscribeTaskChannels(this.$realtime, { projectIds: ids, userId: this.userId }, () =>
        this.refresh()
      )
    },

    stopRealtime() {
      if (this.unsubscribe) this.unsubscribe()
      this.unsubscribe = null
      this.subscribedKey = ''
    },

    onKeydown(event) {
      if (this.showCreate || !isQuickCreateKey(event)) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      this.showCreate = true
    },

    onCreated() {
      this.refresh()
    },
  },
}
</script>
