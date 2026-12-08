<template>
  <PageContainer width="full" data-testid="tasks-page">
    <PageHeader :title="pageTitle" :description="pageDescription">
      <template #actions>
        <div v-if="gate !== 'all'" class="flex items-center rounded-md border p-0.5">
          <Button
            data-testid="tasks-view-board"
            size="sm"
            :variant="filters.layout === 'board' ? 'secondary' : 'ghost'"
            :aria-pressed="filters.layout === 'board'"
            @click="setFilter('layout', 'board')"
          >
            <Icon name="lucide:kanban" class="mr-2 h-4 w-4" />
            Board
          </Button>
          <Button
            data-testid="tasks-view-list"
            size="sm"
            :variant="filters.layout === 'list' ? 'secondary' : 'ghost'"
            :aria-pressed="filters.layout === 'list'"
            @click="setFilter('layout', 'list')"
          >
            <Icon name="lucide:list" class="mr-2 h-4 w-4" />
            List
          </Button>
          <Button
            data-testid="tasks-view-timeline"
            size="sm"
            :variant="filters.layout === 'timeline' ? 'secondary' : 'ghost'"
            :aria-pressed="filters.layout === 'timeline'"
            @click="setFilter('layout', 'timeline')"
          >
            <Icon name="lucide:chart-gantt" class="mr-2 h-4 w-4" />
            Timeline
          </Button>
        </div>
        <Button
          v-if="!personalPage && gate !== 'all'"
          as-child
          variant="outline"
          :class="{ 'pointer-events-none opacity-50': !ready }"
        >
          <NuxtLink to="/tasks/epics" data-testid="tasks-epics-link"
            ><Icon name="lucide:layers" class="mr-2 h-4 w-4" />Epics</NuxtLink
          >
        </Button>
        <Button
          v-if="!personalPage && gate !== 'all'"
          as-child
          variant="outline"
          size="icon"
          :class="{ 'pointer-events-none opacity-50': !ready }"
        >
          <NuxtLink to="/tasks/settings" aria-label="Tasks settings" data-testid="tasks-settings-link"
            ><Icon name="lucide:settings" class="h-4 w-4"
          /></NuxtLink>
        </Button>
        <Button :disabled="!ready" data-testid="tasks-new" @click="openCreate('backlog')">
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New task
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="flex gap-4 overflow-hidden">
      <Skeleton v-for="n in 5" :key="n" class="h-[420px] w-[300px] shrink-0 rounded-xl" />
    </div>

    <TaskAllProjects v-else-if="gate === 'all' && !error" />

    <TaskProjectGate
      v-else-if="gate || error"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="project ? reload() : bootstrap()"
    />

    <div v-else class="flex min-w-0 flex-col gap-4">
      <TaskViewTabs
        v-if="!isPersonal"
        scope="project"
        :project-id="project.id"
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
      <div class="flex flex-wrap items-center gap-2" data-testid="tasks-filters">
        <select
          v-if="!isPersonal"
          :value="filters.assignee"
          :class="selectClass"
          aria-label="Assignee"
          data-testid="tasks-filter-assignee"
          @change="setFilter('assignee', $event.target.value)"
        >
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          <option value="none">Unassigned</option>
          <option v-for="person in members" :key="person.userId" :value="person.userId">{{ person.name }}</option>
        </select>
        <select
          :value="filters.type"
          :class="selectClass"
          aria-label="Type"
          data-testid="tasks-filter-type"
          @change="setFilter('type', $event.target.value)"
        >
          <option value="">All types</option>
          <option v-for="type in types" :key="type.value" :value="type.value">{{ type.label }}</option>
        </select>
        <select
          :value="filters.priority"
          :class="selectClass"
          aria-label="Priority"
          data-testid="tasks-filter-priority"
          @change="setFilter('priority', $event.target.value)"
        >
          <option value="">Any priority</option>
          <option v-for="priority in priorities" :key="priority.value" :value="priority.value">
            {{ priority.label }}
          </option>
        </select>
        <select
          v-if="!isPersonal"
          :value="filters.epic"
          :class="selectClass"
          aria-label="Epic"
          data-testid="tasks-filter-epic"
          @change="setFilter('epic', $event.target.value)"
        >
          <option value="">Any epic</option>
          <option value="none">No epic</option>
          <option v-if="filters.epic && filters.epic !== 'none' && !epicChoice" :value="filters.epic">
            Unknown epic
          </option>
          <option v-for="epic in epics" :key="epic.id" :value="epic.id">{{ epic.key }} {{ epic.title }}</option>
        </select>
        <select
          :value="filters.due"
          :class="selectClass"
          aria-label="Due"
          data-testid="tasks-filter-due"
          @change="setFilter('due', $event.target.value)"
        >
          <option value="">Any due date</option>
          <option v-for="option in dueOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
        <TaskLabelFilter
          v-if="!isPersonal"
          :model-value="filters.labels"
          :labels="labels"
          @update:model-value="setFilter('labels', $event)"
        />
        <select
          v-if="!isPersonal && filters.layout === 'list'"
          :value="filters.group"
          :class="selectClass"
          aria-label="Group"
          data-testid="tasks-group"
          @change="setFilter('group', $event.target.value)"
        >
          <option value="none">No grouping</option>
          <option value="label">Group by label</option>
        </select>
        <Button v-if="hasFilters" variant="ghost" size="sm" data-testid="tasks-filter-clear" @click="clearFilters">
          Clear filters
        </Button>
        <p v-if="refreshError" class="text-sm text-destructive">{{ refreshError }}</p>
      </div>

      <!-- Board -->
      <div v-if="filters.layout === 'board'" data-testid="tasks-board" class="overflow-x-auto pb-4">
        <div class="flex min-w-max gap-4">
          <div
            v-for="column in statuses"
            :key="column.value"
            :data-testid="`tasks-column-${column.value}`"
            class="flex w-[300px] shrink-0 flex-col rounded-xl border bg-muted/30"
          >
            <div class="flex items-center justify-between rounded-t-xl border-b bg-card/50 p-3">
              <h3 class="text-sm font-semibold">{{ column.label }}</h3>
              <div class="flex items-center gap-1">
                <Badge variant="secondary" class="font-mono">{{ columns[column.value]?.length ?? 0 }}</Badge>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-6 w-6"
                  :aria-label="`New task in ${column.label}`"
                  @click="openCreate(column.value)"
                >
                  <Icon name="lucide:plus" class="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div class="relative flex-1">
              <VueDraggable
                v-model="columns[column.value]"
                :group="{ name: 'tasks', pull: true, put: true }"
                :animation="150"
                ghost-class="opacity-40"
                chosen-class="shadow-lg"
                class="min-h-[420px] space-y-3 p-3"
                :data-status="column.value"
                @start="onDragStart"
                @end="onDragEnd"
              >
                <TaskCard
                  v-for="task in columns[column.value]"
                  :key="task.id"
                  :task="task"
                  :to="taskLink(task)"
                  @open="openTask"
                />
              </VueDraggable>
              <div
                v-if="!columns[column.value]?.length"
                class="pointer-events-none absolute inset-0 flex items-start justify-center p-3"
              >
                <div
                  class="flex h-24 w-full items-center justify-center rounded-lg border-2 border-dashed text-sm text-muted-foreground"
                >
                  {{ hasFilters ? 'No matching tasks' : 'Drop here' }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Timeline -->
      <TaskTimeline
        v-else-if="filters.layout === 'timeline'"
        :tasks="tasks"
        :scale="filters.scale"
        :lanes="isPersonal ? 'none' : filters.lanes"
        :lane-options="isPersonal ? [] : timelineLaneOptions"
        :save="saveTaskDates"
        :task-link="taskLink"
        :reset-key="project.id"
        @update:scale="setFilter('scale', $event)"
        @update:lanes="setFilter('lanes', $event)"
      />

      <!-- List grouped by label -->
      <div v-else-if="groupByLabel" data-testid="tasks-list-grouped">
        <p v-if="!sortedTasks.length" class="rounded-lg border px-4 py-10 text-center text-sm text-muted-foreground">
          {{ hasFilters ? 'No tasks match these filters.' : 'No tasks yet. Press N to create one.' }}
        </p>
        <TaskGroupedList v-else :groups="labelGroups" show-labels />
      </div>

      <!-- List -->
      <Card v-else data-testid="tasks-list">
        <CardContent class="overflow-x-auto p-0">
          <table class="w-full text-sm">
            <thead class="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th v-for="column in listColumns" :key="column.key" class="px-4 py-2 font-medium">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 hover:text-foreground"
                    :data-testid="`tasks-sort-${column.key}`"
                    @click="toggleSort(column.key)"
                  >
                    {{ column.label }}
                    <Icon
                      v-if="sort.key === column.key"
                      :name="sort.direction === 'asc' ? 'lucide:arrow-up' : 'lucide:arrow-down'"
                      class="h-3 w-3"
                    />
                  </button>
                </th>
                <template v-if="!isPersonal">
                  <th class="px-4 py-2 font-medium">Labels</th>
                  <th class="px-4 py-2 font-medium">Epic</th>
                  <th class="px-4 py-2 font-medium">Assignees</th>
                </template>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!sortedTasks.length">
                <td :colspan="isPersonal ? 7 : 10" class="px-4 py-10 text-center text-muted-foreground">
                  {{ hasFilters ? 'No tasks match these filters.' : 'No tasks yet. Press N to create one.' }}
                </td>
              </tr>
              <tr
                v-for="task in sortedTasks"
                :key="task.id"
                class="cursor-pointer border-b last:border-0 hover:bg-muted/50"
                :data-testid="`tasks-list-row-${task.key}`"
                @click="openTask(task)"
              >
                <td class="whitespace-nowrap px-4 py-2 font-mono text-xs text-muted-foreground">{{ task.key }}</td>
                <td class="px-4 py-2 font-medium">
                  <NuxtLink
                    :to="taskLink(task)"
                    class="hover:underline focus-visible:underline"
                    :data-testid="`tasks-list-link-${task.key}`"
                    @click.stop
                    >{{ task.title }}</NuxtLink
                  >
                </td>
                <td class="px-4 py-2"><TaskMeta :type="task.type" only="type" labels /></td>
                <td class="whitespace-nowrap px-4 py-2">{{ statusLabel(task.status) }}</td>
                <td class="px-4 py-2"><TaskMeta :priority="task.priority" only="priority" labels /></td>
                <td class="px-4 py-2"><TaskDueDate :date="task.dueDate" :status="task.status" /></td>
                <td class="whitespace-nowrap px-4 py-2 text-muted-foreground">{{ formatDate(task.updatedAt) }}</td>
                <template v-if="!isPersonal">
                  <td class="px-4 py-2">
                    <div class="flex flex-wrap gap-1">
                      <TaskLabelChip v-for="label in task.labels" :key="label.id" :label="label" />
                    </div>
                  </td>
                  <td class="px-4 py-2 text-muted-foreground">{{ task.epic?.title || '' }}</td>
                  <td class="px-4 py-2"><TaskAssignees :assignees="task.assignees" /></td>
                </template>
              </tr>
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>

    <TaskQuickCreateDialog
      v-if="project && ready"
      v-model:open="showCreate"
      :project-id="project.id"
      :project-name="project.name"
      allow-personal
      :members="isPersonal ? [] : members"
      :epics="epics"
      :labels="labels"
      :default-label-ids="defaultLabelIds"
      :default-epic-id="filters.epic && filters.epic !== 'none' ? filters.epic : ''"
      :default-status="createStatus"
      @created="onCreated"
      @label-created="onLabelCreated"
    />
  </PageContainer>
</template>

<script>
import { VueDraggable } from 'vue-draggable-plus'
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { clearPageCommands, setPageCommands } from '~/lib/command-palette'
import tasksPageMixin, { ALL_PROJECTS } from '~/lib/tasks-page-mixin'
import taskViewsMixin from '~/lib/task-views-mixin'
import { DUE_FILTER_OPTIONS } from '~/lib/task-due'
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '~/lib/tasks'
import { splitViewSet } from '~/lib/task-views'
import {
  groupBoardColumns,
  groupTasksByLabel,
  isQuickCreateKey,
  moveAnchors,
  parseTaskFilters,
  sortTasks,
  taskListParams,
} from '~/lib/tasks-view'

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export default {
  name: 'TasksPage',
  components: { VueDraggable },
  mixins: [tasksPageMixin, taskViewsMixin],

  data() {
    return {
      tasks: [],
      // The workspace of an All projects view named in the URL (`resolveWantedProjectId`).
      wantedOrganizationId: '',
      columns: groupBoardColumns([]),
      filters: parseTaskFilters(this.$route.query),
      sort: { key: 'key', direction: 'desc' },
      listRequest: 0,
      showCreate: false,
      // While a card is dragged, refetches wait (they would swap the arrays Sortable is moving).
      dragging: false,
      // Move requests in flight (a second drag may start before the first settles); list responses wait.
      movesInFlight: 0,
      // Bumped when the project changes: moves started in another project no longer count.
      moveEpoch: 0,
      // List params of the last applied response, to catch filter changes during the first load.
      loadedParams: '',
      refreshPending: false,
      createStatus: 'backlog',
      refreshError: null,
      selectClass: SELECT_CLASS,
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      dueOptions: DUE_FILTER_OPTIONS,
      timelineLaneOptions: [
        { value: 'epic', label: 'Rows by epic' },
        { value: 'assignee', label: 'Rows by assignee' },
      ],
      listColumns: [
        { key: 'key', label: 'Key' },
        { key: 'title', label: 'Title' },
        { key: 'type', label: 'Type' },
        { key: 'status', label: 'Status' },
        { key: 'priority', label: 'Priority' },
        { key: 'dueDate', label: 'Due' },
        { key: 'updatedAt', label: 'Updated' },
      ],
    }
  },

  computed: {
    boardPath() {
      return this.personalPage ? '/tasks/personal' : '/tasks'
    },
    pageTitle() {
      if (this.personalPage) return 'Personal tasks'
      return this.gate === 'all' ? 'Tasks in all projects' : 'Tasks'
    },
    pageDescription() {
      if (this.personalPage) return 'Only you can see these. Move one into a project to share it.'
      if (this.gate === 'all') return 'Every project you can open, grouped by project'
      return this.project && !this.gate ? `Plan and track ${this.project.name}'s work` : ''
    },
    hasFilters() {
      // Personal tasks have no assignee or epic filter (a URL may still carry one).
      if (this.personalPage) return Boolean(this.filters.type || this.filters.priority || this.filters.due)
      return Boolean(
        this.filters.assignee ||
        this.filters.type ||
        this.filters.priority ||
        this.filters.epic ||
        this.filters.due ||
        this.filters.labels
      )
    },
    groupByLabel() {
      return !this.isPersonal && this.filters.layout === 'list' && this.filters.group === 'label'
    },
    labelGroups() {
      return groupTasksByLabel(this.sortedTasks)
    },
    /** A new task made while filtering by labels starts with those labels (that still exist). */
    defaultLabelIds() {
      if (this.filters.labels === 'none') return []
      return splitViewSet(this.filters.labels).filter((id) => this.labels.some((label) => label.id === id))
    },
    epicChoice() {
      return this.epics.find((epic) => epic.id === this.filters.epic) || null
    },
    sortedTasks() {
      return sortTasks(this.tasks, this.sort.key, this.sort.direction)
    },
    /** The palette's New task (or New personal task here) opens this board's quick-create, like N. */
    paletteCommands() {
      if (!this.ready) return {}
      const handler = { run: () => this.openCreate('backlog'), shortcut: ['N'] }
      return { handlers: { [this.isPersonal ? 'tasks.new-personal' : 'tasks.new']: handler } }
    },
  },

  watch: {
    paletteCommands: {
      handler(commands) {
        setPageCommands(this, commands)
      },
      immediate: true,
    },
    // `?new=1` (the palette's New task from another page) opens the quick-create once the board is ready.
    '$route.query.new': 'openCreateFromQuery',
    'project.id'(id, previous) {
      this.resetBoardMoves()
      if (!previous) return
      // Views and epics belong to one project: the old project's tabs go, and its view and epic filter leave the
      // URL quietly (they would empty the new board). The new project's views load on their own.
      this.taskViews = []
      this.taskViewsLoaded = false
      const query = { ...this.$route.query }
      delete query.view
      if (typeof query.epic === 'string' && query.epic !== 'none') delete query.epic
      if (typeof query.labels === 'string' && query.labels !== 'none') delete query.labels
      if (JSON.stringify(query) !== JSON.stringify(this.$route.query)) this.$router.replace({ query })
    },
    // All projects or a switched-off tool hides the board, even when the project stays the same.
    gate(value) {
      if (value) this.resetBoardMoves()
    },
    // Changes announced while the board was loading are read once it shows, and a waiting `?new=1` opens.
    ready(value) {
      if (value) this.runPendingRefresh()
      this.openCreateFromQuery()
    },
    '$route.query'() {
      this.syncViewState()
    },
  },

  created() {
    useHead({ title: 'Tasks' })
  },

  mounted() {
    document.addEventListener('keydown', this.onKeydown)
  },

  beforeUnmount() {
    document.removeEventListener('keydown', this.onKeydown)
    clearPageCommands(this)
  },

  methods: {
    /** Moves started on a board the page has left no longer count. */
    resetBoardMoves() {
      this.moveEpoch++
      this.movesInFlight = 0
      this.refreshPending = false
      // A drag in progress when the board unmounted never reaches onDragEnd.
      this.dragging = false
    },

    /** List query; personal tasks have no assignees or epics, so those filters never apply there. */
    listParams() {
      return taskListParams(this.isPersonal ? { ...this.filters, assignee: '', epic: '', labels: '' } : this.filters)
    },

    /**
     * A link to a project view opens that view's project (it carries no project of its own), and a link to an All
     * projects view opens All projects. Anything else, or a view the caller cannot see, stays where the session is
     * (the view is then dropped with a toast).
     */
    async resolveWantedProjectId() {
      this.wantedOrganizationId = ''
      if (this.personalPage || !this.activeViewId) return null
      try {
        const response = await $fetch(`/api/tasks/views/${encodeURIComponent(this.activeViewId)}`)
        if (response?.data?.scope === 'all') {
          // All projects of the view's own workspace.
          this.wantedOrganizationId = response.data.organizationId
          return ALL_PROJECTS
        }
        return response?.data?.scope === 'project' ? response.data.projectId : null
      } catch {
        return null
      }
    },

    /** All projects is not available (fewer than two projects): the view goes, the current project stays. */
    onAllProjectsUnavailable() {
      toast.error('This view is not available')
      const query = { ...this.$route.query }
      delete query.view
      this.$router.replace({ query })
    },

    /** The board always switches to the project it shows (no visiting from All projects). */
    visitedProject() {
      return null
    },

    /** Another project or All projects was chosen: the open view belongs to the old one and leaves quietly. */
    async onTasksProjectChanged() {
      if (this.ignoreProjectEvent || this.personalPage) return
      if (this.activeViewId) {
        const query = { ...this.$route.query }
        delete query.view
        await this.$router.replace({ query })
      }
      await this.bootstrap()
    },

    /** The project's view tabs; none on the Personal page, in All projects or behind a gate. */
    taskViewTarget() {
      if (!this.project || this.gate !== null || this.personalPage || this.isPersonal) return null
      return { scope: 'project', projectId: this.project.id }
    },

    /** Filters from the URL on top of the open view; reloads when they changed. */
    syncViewState() {
      if (this.$route.path !== this.boardPath) return
      const next = this.viewStateFromRoute()
      if (JSON.stringify(next) === JSON.stringify(this.filters)) return
      this.filters = next
      if (this.ready) this.fetchTasks()
    },

    async loadTasksData() {
      // The tabs fill in when they arrive; only a view named in the URL holds the first load back.
      const views = this.loadTaskViews()
      // A view named in the URL: its filters decide the first load.
      if (this.activeViewId) {
        await views
        this.filters = this.viewStateFromRoute()
      }
      await Promise.all([this.fetchTasks({ initial: true }), this.loadMembers(), this.loadEpics(), this.loadLabels()])
      // Filters changed while members were still loading (controls work before the page is ready).
      if (this.loadedParams !== JSON.stringify(this.listParams())) await this.fetchTasks()
    },

    async fetchTasks({ initial = false } = {}) {
      if (!this.project) return
      const projectId = this.project.id
      const request = ++this.listRequest
      const params = this.listParams()
      try {
        const response = await $fetch(this.tasksApi(), { query: params })
        if (this.project?.id !== projectId || request !== this.listRequest) return
        if (this.applyTasks(response.data || [])) this.loadedParams = JSON.stringify(params)
        this.refreshError = null
      } catch (err) {
        if (this.project?.id !== projectId || request !== this.listRequest) return
        if (initial) throw err
        this.handleTasksError(err, 'Could not load tasks')
        return
      }
      // Filters changed while this request ran (e.g. a view switch during the first load): load them now.
      if (JSON.stringify(this.listParams()) !== JSON.stringify(params)) await this.fetchTasks()
    },

    /** Shows a list response, unless a card is being dragged or moved: then one refresh runs afterwards. */
    /** Returns whether the list was applied. */
    applyTasks(list) {
      if (this.dragging || this.movesInFlight > 0) {
        this.refreshPending = true
        return false
      }
      this.tasks = list
      this.columns = groupBoardColumns(list.map((task) => ({ ...task })))
      return true
    },

    runPendingRefresh() {
      if (!this.refreshPending || this.dragging || this.movesInFlight > 0) return
      this.refreshPending = false
      this.onTasksRealtimeChange()
    },

    async reload() {
      this.isLoading = true
      this.error = null
      try {
        await this.fetchTasks({ initial: true })
      } catch (err) {
        this.handleTasksError(err, 'Could not load tasks')
      } finally {
        this.isLoading = false
      }
    },

    /** Realtime: another person (or tab) changed a task. Quiet refetch that keeps the board on errors. */
    async onTasksRealtimeChange() {
      if (!this.ready) {
        if (this.isLoading) this.refreshPending = true
        return
      }
      // Epics and labels may have been added or renamed too; their lists never move cards.
      this.loadEpics()
      this.loadLabels()
      if (this.dragging || this.movesInFlight > 0) {
        this.refreshPending = true
        return
      }
      const projectId = this.project.id
      const request = ++this.listRequest
      try {
        const response = await $fetch(this.tasksApi(), { query: this.listParams() })
        if (this.project?.id !== projectId || request !== this.listRequest) return
        this.applyTasks(response.data || [])
        this.refreshError = null
      } catch (err) {
        if (this.project?.id === projectId && request === this.listRequest) {
          this.refreshError = apiErrorMessage(err, 'Could not refresh the board')
        }
      }
    },

    setFilter(name, value) {
      this.writeViewState({ ...this.filters, [name]: value })
    },

    clearFilters() {
      // Only the filters: layout, scale and lanes are how the tasks are shown.
      const { layout, group, scale, lanes } = this.filters
      this.writeViewState({ ...parseTaskFilters({}), layout, group, scale, lanes })
    },

    toggleSort(key) {
      if (this.sort.key === key) this.sort.direction = this.sort.direction === 'asc' ? 'desc' : 'asc'
      else this.sort = { key, direction: key === 'updatedAt' || key === 'key' ? 'desc' : 'asc' }
    },

    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },

    formatDate(value) {
      return value ? new Date(value).toLocaleDateString() : ''
    },

    openTask(task) {
      navigateTo(this.taskLink(task))
    },

    openCreate(status) {
      if (!this.ready) return
      this.createStatus = status
      this.showCreate = true
    },

    openCreateFromQuery() {
      if (!this.ready || this.$route.query.new !== '1' || this.$route.path !== this.boardPath) return
      const query = { ...this.$route.query }
      delete query.new
      this.$router.replace({ query })
      this.openCreate('backlog')
    },

    onKeydown(event) {
      if (this.showCreate || !isQuickCreateKey(event)) return
      // Another dialog or menu is open: N belongs to it.
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      this.openCreate('backlog')
    },

    async onCreated() {
      await this.fetchTasks()
    },

    onDragStart() {
      // Responses arriving from now on are held back (applyTasks) until the move settles.
      this.dragging = true
    },

    async onDragEnd(evt) {
      this.dragging = false
      const toStatus = evt.to?.dataset?.status
      const fromStatus = evt.from?.dataset?.status
      const movedId = evt.item?.dataset?.taskId
      const column = (toStatus && this.columns[toStatus]) || []
      const index = column.findIndex((task) => task.id === movedId)
      const unchanged = toStatus === fromStatus && evt.oldIndex === evt.newIndex
      if (!toStatus || !fromStatus || index === -1 || unchanged) {
        this.runPendingRefresh()
        return
      }
      const moved = column[index]
      const anchors = moveAnchors(column, index)
      moved.status = toStatus
      // Reads started before the drop would put the card back: drop them and read once the move settles.
      this.listRequest++
      this.refreshPending = true
      this.movesInFlight++
      const epoch = this.moveEpoch
      let failed = false
      try {
        const response = await $fetch(this.tasksApi(`/${moved.id}/move`), {
          method: 'POST',
          body: { status: toStatus, ...anchors },
        })
        const updated = response.data
        if (epoch !== this.moveEpoch) return
        this.tasks = this.tasks.map((task) => (task.id === updated.id ? updated : task))
        Object.assign(moved, updated)
      } catch (err) {
        // Not for a move from a project the page has since left.
        if (epoch === this.moveEpoch) toast.error(apiErrorMessage(err, 'Could not move the task'))
        failed = true
      } finally {
        if (epoch === this.moveEpoch) this.movesInFlight--
      }
      // The page has moved on to another project: this move's board is gone.
      if (epoch !== this.moveEpoch) return
      if (failed && this.movesInFlight === 0) {
        this.refreshPending = false
        await this.fetchTasks()
      } else {
        this.runPendingRefresh()
      }
    },

    /**
     * Timeline: saves a task's dates. Like a card move, list reads started before it are dropped and the board
     * refreshes once every write settled; the saved task replaces the old one before the promise resolves.
     */
    async saveTaskDates(task, dates) {
      const epoch = this.moveEpoch
      this.listRequest++
      this.refreshPending = true
      this.movesInFlight++
      try {
        const response = await $fetch(this.tasksApi(`/${task.id}`), { method: 'PATCH', body: dates })
        if (epoch !== this.moveEpoch) return
        const updated = response.data
        this.tasks = this.tasks.map((item) => (item.id === updated.id ? updated : item))
      } finally {
        if (epoch === this.moveEpoch) {
          this.movesInFlight--
          this.runPendingRefresh()
        }
      }
    },

    taskLink(task) {
      return { path: `/tasks/${task.key}`, query: { from: this.$route.fullPath } }
    },
  },
}
</script>
