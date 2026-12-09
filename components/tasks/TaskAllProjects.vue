<template>
  <div class="flex min-w-0 flex-col gap-4 max-sm:gap-2" data-testid="tasks-all-projects">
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
    <div
      class="flex flex-wrap items-center gap-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none]"
      data-testid="tasks-all-filters"
    >
      <div class="flex items-center rounded-md border p-0.5 max-sm:shrink-0 max-sm:rounded-full">
        <Button
          v-for="option in layouts"
          :key="option.value"
          size="sm"
          :variant="filters.layout === option.value ? 'secondary' : 'ghost'"
          :aria-pressed="filters.layout === option.value"
          :data-testid="`tasks-all-layout-${option.value}`"
          @click="setFilter('layout', option.value)"
        >
          <Icon :name="option.icon" class="mr-2 h-4 w-4" />
          {{ option.label }}
        </Button>
      </div>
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
      <select
        :value="filters.due"
        :class="selectClass"
        aria-label="Due"
        data-testid="tasks-all-filter-due"
        @change="setFilter('due', $event.target.value)"
      >
        <option value="">Any due date</option>
        <option v-for="option in dueOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>
      <Button
        v-if="filters.layout !== 'timeline'"
        size="sm"
        class="max-sm:shrink-0"
        :variant="selectMode ? 'secondary' : 'ghost'"
        :aria-pressed="selectMode"
        data-testid="tasks-all-select"
        @click="setSelectMode(!selectMode)"
      >
        <Icon name="lucide:list-checks" class="mr-2 h-4 w-4" />
        Select
      </Button>
      <p v-if="refreshError || moreError" class="text-sm text-destructive">{{ refreshError || moreError }}</p>
    </div>

    <TaskPullRefresh :refresh="pullRefresh" :disabled="loading">
      <div v-if="loading" class="space-y-3">
        <Skeleton v-for="n in 3" :key="n" class="h-32 w-full rounded-xl" />
      </div>
      <Card v-else-if="error" data-testid="tasks-all-error">
        <CardContent class="py-8 text-center">
          <p class="mb-3 text-sm text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load()">Retry</Button>
        </CardContent>
      </Card>
      <Card v-else-if="!groups.length && filters.layout === 'list'">
        <CardContent class="py-10 text-center text-sm text-muted-foreground" data-testid="tasks-all-empty">
          No tasks in these projects{{ hasFilters ? ' match these filters' : ' yet' }}.
        </CardContent>
      </Card>
      <template v-else>
        <TaskTimeline
          v-if="filters.layout === 'timeline'"
          :tasks="tasks"
          :scale="filters.scale"
          :lanes="filters.lanes"
          :lane-options="timelineLaneOptions"
          :projects="projects"
          :save="saveTaskDates"
          :task-link="taskLink"
          @update:scale="setFilter('scale', $event)"
          @update:lanes="setFilter('lanes', $event)"
        />
        <TaskCrossBoard
          v-else-if="filters.layout === 'board'"
          :tasks="tasks"
          :projects="projects"
          :task-link="taskLink"
          :select-mode="selectMode"
          :selected-ids="selectedTaskIds"
          :disabled="Boolean(actionsTask)"
          @move="moveTaskAcross"
          @toggle-done="toggleTaskDone"
          @select="toggleTaskSelected"
          @actions="openTaskActions"
        />
        <TaskGroupedList
          v-else
          :groups="groups"
          :projects="projects"
          quick-done
          :select-mode="selectMode"
          :selected-ids="selectedTaskIds"
          @toggle-done="toggleTaskDone"
          @select="toggleTaskSelected"
          @actions="openTaskActions"
          @delete="deleteTasks([$event])"
          @done="markTasksDone([$event])"
        />
        <div v-if="hasMore" class="flex justify-center">
          <Button variant="outline" :disabled="loadingMore" data-testid="tasks-all-more" @click="loadMore">
            Load more
          </Button>
        </div>
      </template>
    </TaskPullRefresh>
    <TaskBulkBar
      v-if="selectMode && filters.layout !== 'timeline' && !loading && !error"
      :tasks="selectedTasks"
      @update="bulkUpdateSelected"
      @delete="bulkDeleteSelected"
      @clear="clearTaskSelection"
    />
    <TaskActionsSheet
      :task="actionsTask"
      :projects="projects"
      :to="actionsTask ? taskLink(actionsTask) : ''"
      @close="closeTaskActions"
      @update="taskActionUpdate"
      @delete="taskActionDelete"
      @transfer="taskActionTransfer"
    />
  </div>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'
import { applyViewQuery, defaultViewState } from '~/lib/task-views'
import taskActionsMixin from '~/lib/task-actions-mixin'
import taskViewsMixin from '~/lib/task-views-mixin'
import { subscribeTaskChannels } from '~/lib/tasks-realtime'
import { DUE_FILTER_OPTIONS } from '~/lib/task-due'
import { appendTasks, dueParams, groupTasksByProject, rereadTaskPages, taskHref } from '~/lib/tasks-view'

const PAGE = 200

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-8 max-sm:shrink-0 max-sm:rounded-full max-sm:px-3 max-sm:text-xs'

/**
 * All projects on `/tasks`: the tasks of every project in view, grouped by project (personal tasks never
 * appear here). Rows open each task in its own project and take quick actions there (Done, select, bulk changes);
 * refreshes when any of them changes.
 * Filters live in the URL (on top of an open saved view), like the project board's.
 */
export default {
  name: 'TaskAllProjects',
  mixins: [taskViewsMixin, taskActionsMixin],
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
      left: false,
      filters: applyViewQuery('all', defaultViewState('all'), this.$route.query),
      unsubscribe: null,
      unregisterReconnect: null,
      subscribedKey: '',
      // Set once the first load starts: URL changes before that are read by it.
      started: false,
      selectClass: SELECT_CLASS,
      dueOptions: DUE_FILTER_OPTIONS,
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      layouts: [
        { value: 'board', label: 'Board', icon: 'lucide:kanban' },
        { value: 'list', label: 'List', icon: 'lucide:list' },
        { value: 'timeline', label: 'Timeline', icon: 'lucide:chart-gantt' },
      ],
      timelineLaneOptions: [
        { value: 'project', label: 'Rows by project' },
        { value: 'assignee', label: 'Rows by assignee' },
      ],
    }
  },
  computed: {
    groups() {
      return groupTasksByProject(this.tasks, this.projects)
    },
    hasFilters() {
      return Boolean(this.filters.assignee || this.filters.type || this.filters.priority || this.filters.due)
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
    this.left = true
    this.request++
    this.stopRealtime()
    if (this.unregisterReconnect) this.unregisterReconnect()
  },
  methods: {
    taskViewTarget() {
      return { scope: 'all' }
    },

    /** Filters from the URL on top of the open view; reloads when the list they ask for changed. */
    syncViewState() {
      if (this.$route.path !== '/tasks' || !this.started) return
      const next = this.viewStateFromRoute()
      if (JSON.stringify(next) === JSON.stringify(this.filters)) return
      const before = JSON.stringify(this.params(0))
      this.filters = next
      // Layout, scale and lanes are only how the list is shown.
      if (JSON.stringify(this.params(0)) !== before) this.load()
    },

    /** Timeline: saves a task's dates in its own project (or personal tasks), then re-reads the list quietly. */
    async saveTaskDates(task, dates) {
      const space = task.projectId || 'personal'
      const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(space)}/${task.id}`, {
        method: 'PATCH',
        body: dates,
      })
      const updated = response.data
      if (this.left) return
      this.tasks = this.tasks.map((item) => (item.id === updated.id ? updated : item))
      // A list load started before this write may answer with the old dates: restart it instead of waiting.
      if (this.loading) this.load()
      else this.refresh()
    },

    taskLink(task) {
      return taskHref(task, this.$route.fullPath)
    },

    setFilter(name, value) {
      this.writeViewState({ ...this.filters, [name]: value })
    },

    params(offset, limit = PAGE) {
      // A list of every task, Done included (board retention is for the board).
      const params = { limit: String(limit), offset: String(offset) }
      for (const name of ['assignee', 'type', 'priority']) if (this.filters[name]) params[name] = this.filters[name]
      // The board leaves out Done tasks past each project's retention, like a project board.
      if (this.filters.layout === 'board') params.board = '1'
      return { ...params, ...dueParams(this.filters.due) }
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
      // Quick actions in flight: one refresh runs once they settle (taskActionsEnd).
      if (this.taskWritesInFlight) {
        this.taskRefreshWanted = true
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
        // A quick action started meanwhile: this answer may predate it.
        if (this.taskWritesInFlight) {
          this.taskRefreshWanted = true
          return
        }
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
      this.pruneTaskSelection()
      this.startRealtime()
    },

    // Quick actions (lib/task-actions-mixin.ts).
    taskActionsList() {
      return this.tasks
    },
    taskActionsReplace(changed) {
      const byId = new Map(changed.map((task) => [task.id, task]))
      this.tasks = this.tasks.map((task) => byId.get(task.id) || task)
    },
    taskActionsRemove(ids) {
      this.tasks = this.tasks.filter((task) => !ids.includes(task.id))
    },
    taskActionsInsert(restored) {
      this.tasks = appendTasks(this.tasks, restored)
    },
    taskActionsRefresh() {
      this.refresh()
    },
    /** Pull to refresh: a quiet re-read of everything shown. */
    pullRefresh() {
      // After a failed first load the error card goes only with a fresh load.
      return this.error ? this.load() : this.refresh()
    },
    taskActionsActive() {
      return !this.loading && !this.error && this.filters.layout !== 'timeline'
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
