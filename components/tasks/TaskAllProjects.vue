<template>
  <div class="flex min-w-0 flex-col gap-4" data-testid="tasks-all-projects">
    <TaskViewTabs
      scope="all"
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
    <div class="flex flex-wrap items-center gap-2" data-testid="tasks-all-filters">
      <select
        :value="filters.assignee"
        :class="selectClass"
        aria-label="Assignee"
        data-testid="tasks-all-filter-assignee"
        @change="setFilter('assignee', $event.target.value)"
      >
        <option value="">Anyone</option>
        <option value="me">Assigned to me</option>
        <option value="none">Unassigned</option>
      </select>
      <select
        :value="filters.type"
        :class="selectClass"
        aria-label="Type"
        data-testid="tasks-all-filter-type"
        @change="setFilter('type', $event.target.value)"
      >
        <option value="">All types</option>
        <option v-for="type in types" :key="type.value" :value="type.value">{{ type.label }}</option>
      </select>
      <select
        :value="filters.priority"
        :class="selectClass"
        aria-label="Priority"
        data-testid="tasks-all-filter-priority"
        @change="setFilter('priority', $event.target.value)"
      >
        <option value="">Any priority</option>
        <option v-for="priority in priorities" :key="priority.value" :value="priority.value">
          {{ priority.label }}
        </option>
      </select>
      <p v-if="refreshError || moreError" class="text-sm text-destructive">{{ refreshError || moreError }}</p>
    </div>

    <div v-if="loading" class="space-y-3">
      <Skeleton v-for="n in 3" :key="n" class="h-32 w-full rounded-xl" />
    </div>
    <Card v-else-if="error" data-testid="tasks-all-error">
      <CardContent class="py-8 text-center">
        <p class="mb-3 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load()">Retry</Button>
      </CardContent>
    </Card>
    <Card v-else-if="!groups.length">
      <CardContent class="py-10 text-center text-sm text-muted-foreground" data-testid="tasks-all-empty">
        No tasks in these projects{{ hasFilters ? ' match these filters' : ' yet' }}.
      </CardContent>
    </Card>
    <template v-else>
      <TaskGroupedList :groups="groups" :projects="projects" />
      <div v-if="hasMore" class="flex justify-center">
        <Button variant="outline" :disabled="loadingMore" data-testid="tasks-all-more" @click="loadMore">
          Load more
        </Button>
      </div>
    </template>
  </div>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'
import { applyViewQuery, defaultViewState } from '~/lib/task-views'
import taskViewsMixin from '~/lib/task-views-mixin'
import { subscribeTaskChannels } from '~/lib/tasks-realtime'
import { appendTasks, groupTasksByProject, rereadTaskPages } from '~/lib/tasks-view'

const PAGE = 200

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * All projects on `/tasks`: the tasks of every project in view, grouped by project (personal tasks never
 * appear here). Read-only rows that open each task in its own project; refreshes when any of them changes.
 * Filters live in the URL (on top of an open saved view), like the project board's.
 */
export default {
  name: 'TaskAllProjects',
  mixins: [taskViewsMixin],
  data() {
    return {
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
      filters: applyViewQuery('all', defaultViewState('all'), this.$route.query),
      unsubscribe: null,
      unregisterReconnect: null,
      subscribedKey: '',
      // Set once the first load starts: URL changes before that are read by it.
      started: false,
      selectClass: SELECT_CLASS,
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
    }
  },
  computed: {
    groups() {
      return groupTasksByProject(this.tasks, this.projects)
    },
    hasFilters() {
      return Boolean(this.filters.assignee || this.filters.type || this.filters.priority)
    },
  },
  watch: {
    '$route.query'() {
      this.syncViewState()
    },
  },
  async mounted() {
    if (this.$realtime?.onReconnect) this.unregisterReconnect = this.$realtime.onReconnect(() => this.refresh())
    const views = this.loadTaskViews()
    // A view named in the URL: its filters decide the first load.
    if (this.activeViewId) {
      await views
      // Left while the views loaded: nothing may subscribe after unmount.
      if (this.$.isUnmounted) return
      this.filters = this.viewStateFromRoute()
    }
    this.started = true
    await this.load()
  },
  beforeUnmount() {
    this.request++
    this.stopRealtime()
    if (this.unregisterReconnect) this.unregisterReconnect()
  },
  methods: {
    taskViewTarget() {
      return { scope: 'all' }
    },

    /** Filters from the URL on top of the open view; reloads when they changed. */
    syncViewState() {
      if (this.$route.path !== '/tasks' || !this.started) return
      const next = this.viewStateFromRoute()
      if (JSON.stringify(next) === JSON.stringify(this.filters)) return
      this.filters = next
      this.load()
    },

    setFilter(name, value) {
      this.writeViewState({ ...this.filters, [name]: value })
    },

    params(offset, limit = PAGE) {
      // A list of every task, Done included (board retention is for the board).
      const params = { limit: String(limit), offset: String(offset) }
      for (const name of ['assignee', 'type', 'priority']) if (this.filters[name]) params[name] = this.filters[name]
      return params
    },

    /** First page for the current filters; anything older still in flight is dropped. */
    async load() {
      const request = ++this.request
      this.loading = true
      // A Load more of the previous filters is dropped with them.
      this.loadingMore = false
      this.error = null
      this.moreError = null
      try {
        const response = await $fetch('/api/tasks/all', { query: this.params(0) })
        if (request !== this.request) return
        this.apply(response.data)
        // The list is fresh again, so an earlier refresh failure no longer applies.
        this.refreshError = null
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load tasks')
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
        const response = await $fetch('/api/tasks/all', { query: this.params(this.tasks.length) })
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
            $fetch('/api/tasks/all', { query: this.params(offset, limit) }).then((response) => response.data),
          this.tasks.length,
          PAGE
        )
        if (request !== this.request) return
        this.apply(data)
        this.refreshError = null
        this.moreError = null
      } catch (err) {
        if (request === this.request) this.refreshError = apiErrorMessage(err, 'Could not refresh tasks')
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
      const ids = this.projects.map((project) => project.id)
      const key = ids.join(',')
      if (key === this.subscribedKey) return
      this.stopRealtime()
      this.subscribedKey = key
      this.unsubscribe = subscribeTaskChannels(this.$realtime, { projectIds: ids, userId: null }, () => this.refresh())
    },

    stopRealtime() {
      if (this.unsubscribe) this.unsubscribe()
      this.unsubscribe = null
      this.subscribedKey = ''
    },
  },
}
</script>
