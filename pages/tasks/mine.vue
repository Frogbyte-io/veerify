<template>
  <PageContainer width="full" data-testid="my-tasks-page">
    <TaskMobileHeader context="Tasks" title="My tasks" @new="showCreate = true" />
    <PageHeader
      class="max-sm:hidden"
      title="My tasks"
      description="Tasks from every project you can open, and your personal tasks"
    >
      <template #actions>
        <Button data-testid="my-tasks-new" @click="showCreate = true">
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New task
        </Button>
      </template>
    </PageHeader>

    <div class="flex min-w-0 flex-col gap-4 max-sm:gap-2">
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
      <div
        class="flex flex-wrap items-center gap-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none]"
        data-testid="my-tasks-filters"
      >
        <div class="flex items-center rounded-md border p-0.5 max-sm:shrink-0 max-sm:rounded-full">
          <Button
            v-for="option in layouts"
            :key="option.value"
            size="sm"
            :variant="filters.layout === option.value ? 'secondary' : 'ghost'"
            :aria-pressed="filters.layout === option.value"
            :data-testid="`my-tasks-layout-${option.value}`"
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
          :value="filters.due"
          :class="selectClass"
          aria-label="Due"
          data-testid="my-tasks-filter-due"
          @change="setFilter('due', $event.target.value)"
        >
          <option value="">Any due date</option>
          <option v-for="option in dueOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <select
          v-if="filters.layout === 'list'"
          :value="filters.group"
          :class="selectClass"
          aria-label="Group by"
          data-testid="my-tasks-group"
          @change="setFilter('group', $event.target.value)"
        >
          <option value="project">Group by project</option>
          <option value="status">Group by status</option>
          <option value="due">Group by due date</option>
        </select>
        <Button
          v-if="filters.layout !== 'timeline'"
          size="sm"
          class="max-sm:shrink-0"
          :variant="selectMode ? 'secondary' : 'ghost'"
          :aria-pressed="selectMode"
          data-testid="my-tasks-select"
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
        <Card v-else-if="error" data-testid="my-tasks-error">
          <CardContent class="py-8 text-center">
            <p class="mb-3 text-sm text-destructive">{{ error }}</p>
            <Button variant="outline" size="sm" @click="load()">Retry</Button>
          </CardContent>
        </Card>
        <Card v-else-if="!groups.length && filters.layout === 'list'">
          <CardContent class="py-10 text-center text-sm text-muted-foreground" data-testid="my-tasks-empty">
            {{ emptyText }}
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
            :show-project="filters.group === 'status'"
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
            <Button variant="outline" :disabled="loadingMore" data-testid="my-tasks-more" @click="loadMore">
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

    <!-- Personal first, as before; any project in view (every workspace) can be picked instead. -->
    <TaskQuickCreateDialog
      v-model:open="showCreate"
      project-id="personal"
      allow-personal
      :project-choices="projects"
      @created="onCreated"
    />
  </PageContainer>
</template>

<script>
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage } from '~/lib/api-error'
import { setPageCommands, clearPageCommands } from '~/lib/command-palette'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { TASK_STATUSES, TASK_STATUS_LABELS, TASK_TYPES, TASK_TYPE_LABELS } from '~/lib/tasks'
import taskActionsMixin from '~/lib/task-actions-mixin'
import taskViewsMixin from '~/lib/task-views-mixin'
import { DUE_FILTER_OPTIONS, groupTasksByDue } from '~/lib/task-due'
import { todayInZone } from '~/lib/task-timeline'
import { rememberReminderTimeZone } from '~/lib/task-time-zone'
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
  taskHref,
} from '~/lib/tasks-view'

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-8 max-sm:shrink-0 max-sm:rounded-full max-sm:px-3 max-sm:text-xs'

/**
 * My tasks: every task the user can open in all their workspaces (projects with Tasks on) plus their personal
 * tasks, starting with the ones assigned to them. Filters live in the URL (on top of an open saved view); pages
 * load 100 at a time.
 */
export default {
  name: 'MyTasksPage',
  mixins: [taskViewsMixin, taskActionsMixin],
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
      dueOptions: DUE_FILTER_OPTIONS,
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
      if (this.filters.group === 'due') return groupTasksByDue(this.tasks, todayInZone())
      return this.filters.group === 'status'
        ? groupTasksByStatus(this.tasks)
        : groupTasksByProject(this.tasks, this.projects)
    },
    projectChoice() {
      return this.projects.find((option) => option.id === this.filters.project) || null
    },
    emptyText() {
      return this.filters.assignee === 'me' &&
        !this.filters.project &&
        !this.filters.status &&
        !this.filters.type &&
        !this.filters.due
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
    rememberReminderTimeZone()
    document.addEventListener('keydown', this.onKeydown)
    // The palette's New personal task opens this page's quick-create, like N.
    setPageCommands(this, {
      handlers: { 'tasks.new-personal': { run: () => (this.showCreate = true), shortcut: ['N'] } },
      actions: this.taskActionCommands(),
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
      const before = JSON.stringify(myTaskListParams(this.filters, 0))
      this.filters = next
      this.writeViewState(next)
      // Grouping, layout, scale and lanes are only how the list is shown.
      if (JSON.stringify(myTaskListParams(next, 0)) !== before) this.load()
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
      const reload = JSON.stringify(myTaskListParams(next, 0)) !== JSON.stringify(myTaskListParams(this.filters, 0))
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
            $fetch('/api/tasks/mine', {
              query: { ...myTaskListParams(this.filters, offset), limit: String(limit) },
            }).then((response) => response.data),
          this.tasks.length,
          100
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
        if (request === this.request) this.refreshError = apiErrorMessage(err, 'Could not refresh your tasks')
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
  },
}
</script>
