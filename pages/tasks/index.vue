<template>
  <PageContainer width="full" data-testid="tasks-page">
    <TaskMobileHeader
      :context="mobileContext"
      :title="gate === 'all' ? 'All projects' : 'Tasks'"
      :can-create="canCreate"
      @new="openCreate('backlog')"
    />
    <PageHeader class="max-sm:hidden" :title="pageTitle" :description="pageDescription">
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
        <span v-if="createBlockedReason" class="text-xs text-muted-foreground" data-testid="tasks-new-blocked">{{
          createBlockedReason
        }}</span>
        <Button
          :disabled="!canCreate"
          :title="createBlockedReason || undefined"
          data-testid="tasks-new"
          @click="openCreate('backlog')"
        >
          <Icon name="lucide:plus" class="mr-2 h-4 w-4" />
          New task
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="flex gap-4 overflow-hidden">
      <Skeleton v-for="n in 5" :key="n" class="h-[420px] w-[300px] shrink-0 rounded-xl" />
    </div>

    <TaskAllProjects v-else-if="gate === 'all' && !error" ref="allProjects" />

    <TaskProjectGate
      v-else-if="gate || error"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="project ? reload() : bootstrap()"
    />

    <div v-else class="flex min-w-0 flex-col gap-4 max-sm:gap-2">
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
      <div
        class="flex flex-wrap items-center gap-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none]"
        data-testid="tasks-filters"
      >
        <!-- Phones: the header's layout buttons and Epics link, as chips. -->
        <select
          :value="filters.layout"
          :class="[selectClass, 'sm:hidden']"
          aria-label="Layout"
          data-testid="tasks-layout-mobile"
          @change="setFilter('layout', $event.target.value)"
        >
          <option value="board">Board</option>
          <option value="list">List</option>
          <option value="timeline">Timeline</option>
        </select>
        <NuxtLink
          v-if="!personalPage"
          to="/tasks/epics"
          class="inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-xs sm:hidden"
          >Epics</NuxtLink
        >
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
        <Button
          v-if="filters.layout !== 'timeline'"
          size="sm"
          class="max-sm:shrink-0"
          :variant="selectMode ? 'secondary' : 'ghost'"
          :aria-pressed="selectMode"
          data-testid="tasks-select"
          @click="setSelectMode(!selectMode)"
        >
          <Icon name="lucide:list-checks" class="mr-2 h-4 w-4" />
          Select
        </Button>
        <p v-if="refreshError" class="text-sm text-destructive">{{ refreshError }}</p>
      </div>

      <TaskPullRefresh :refresh="pullRefresh" :disabled="!ready">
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
                  :delay="boardDragDelay"
                  :delay-on-touch-only="true"
                  :disabled="Boolean(actionsTask) || selectMode"
                  ghost-class="opacity-40"
                  :chosen-class="chosenClass"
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
                    quick-done
                    :select-mode="selectMode"
                    :selected="selectedTaskIds.includes(task.id)"
                    @open="openTask"
                    @toggle-done="toggleTaskDone"
                    @select="toggleTaskSelected"
                    @actions="openTaskActions"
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
          <TaskGroupedList
            v-else
            :groups="labelGroups"
            show-labels
            quick-done
            :select-mode="selectMode"
            :selected-ids="selectedTaskIds"
            @toggle-done="toggleTaskDone"
            @done="markTasksDone([$event])"
            @select="toggleTaskSelected"
            @actions="openTaskActions"
            @delete="deleteTasks([$event])"
          />
        </div>

        <!-- List -->
        <Card
          v-else
          class="max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none"
          data-testid="tasks-list"
        >
          <CardContent class="overflow-x-auto p-0">
            <table class="hidden w-full text-sm sm:table">
              <thead class="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th class="w-10 px-4 py-2"><span class="sr-only">Done</span></th>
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
                  <th class="w-10 px-2 py-2"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!sortedTasks.length">
                  <td :colspan="isPersonal ? 9 : 12" class="px-4 py-10 text-center text-muted-foreground">
                    {{ hasFilters ? 'No tasks match these filters.' : 'No tasks yet. Press N to create one.' }}
                  </td>
                </tr>
                <tr
                  v-for="task in sortedTasks"
                  :key="task.id"
                  class="cursor-pointer border-b last:border-0 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  :class="{ 'bg-primary/5': selectMode && selectedTaskIds.includes(task.id) }"
                  tabindex="0"
                  :aria-selected="selectMode ? (selectedTaskIds.includes(task.id) ? 'true' : 'false') : undefined"
                  :data-task-id="task.id"
                  :data-testid="`tasks-list-row-${task.key}`"
                  @click.capture="selectMode && $event.target?.closest?.('a') && $event.preventDefault()"
                  @click="selectMode ? toggleTaskSelected(task) : openTask(task)"
                  @keydown.enter.self="openTask(task)"
                  @contextmenu="onRowContextMenu($event, task)"
                >
                  <td class="px-4 py-2">
                    <span class="inline-flex items-center gap-3">
                      <Checkbox
                        v-if="selectMode"
                        :model-value="selectedTaskIds.includes(task.id)"
                        :aria-label="`Select ${task.key}`"
                        :data-testid="`task-select-${task.key}`"
                        @update:model-value="toggleTaskSelected(task)"
                        @click.stop
                      />
                      <TaskDoneCheck :task="task" @toggle="toggleTaskDone" />
                    </span>
                  </td>
                  <td class="whitespace-nowrap px-4 py-2 font-mono text-xs text-muted-foreground">{{ task.key }}</td>
                  <td class="px-4 py-2 font-medium">
                    <NuxtLink
                      :to="taskLink(task)"
                      class="hover:underline focus-visible:underline"
                      :data-testid="`tasks-list-link-${task.key}`"
                      @click.stop="selectMode && toggleTaskSelected(task)"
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
                  <td class="w-10 px-2 py-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      class="h-7 w-7 text-muted-foreground"
                      :aria-label="`Actions for ${task.key}`"
                      :data-testid="`tasks-list-actions-${task.key}`"
                      @click.stop="openTaskActions(task)"
                    >
                      <Icon name="lucide:ellipsis" class="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              </tbody>
            </table>
            <!-- Phones: rows that swipe (Done / Delete) and long-press for the action sheet. -->
            <ul class="text-sm sm:hidden" data-testid="tasks-list-mobile">
              <li v-if="!sortedTasks.length" class="px-4 py-10 text-center text-muted-foreground">
                {{ hasFilters ? 'No tasks match these filters.' : 'No tasks yet.' }}
              </li>
              <TaskRow
                v-for="task in sortedTasks"
                :key="task.id"
                :task="task"
                :to="taskLink(task)"
                :select-mode="selectMode"
                :selected="selectedTaskIds.includes(task.id)"
                :secondary="statusLabel(task.status)"
                :testid="`tasks-mobile-row-${task.key}`"
                link-testid="tasks-mobile-link"
                @toggle-done="toggleTaskDone"
                @select="toggleTaskSelected"
                @actions="openTaskActions"
                @delete="deleteTasks([$event])"
                @done="markTasksDone([$event])"
              />
            </ul>
          </CardContent>
        </Card>
      </TaskPullRefresh>
    </div>

    <TaskBulkBar
      v-if="ready && selectMode && filters.layout !== 'timeline'"
      class="mt-4"
      :tasks="selectedTasks"
      @update="bulkUpdateSelected"
      @delete="bulkDeleteSelected"
      @clear="clearTaskSelection"
    />

    <TaskActionsSheet
      v-if="ready"
      :task="actionsTask"
      :projects="createProjects"
      :to="actionsTask ? taskLink(actionsTask) : ''"
      @close="closeTaskActions"
      @update="taskActionUpdate"
      @delete="taskActionDelete"
      @transfer="taskActionTransfer"
    />

    <TaskQuickCreateDialog
      v-if="project && canCreate"
      v-model:open="showCreate"
      :project-id="createProjectId || project.id"
      :project-name="gate === 'all' ? '' : project.name"
      allow-personal
      :project-choices="createProjects"
      :lists-project-id="gate === 'all' ? '' : project.id"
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
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { activeProjectStore } from '~/lib/active-project'
import { clearPageCommands, setPageCommands } from '~/lib/command-palette'
import { BOARD_TOUCH_DRAG_DELAY_MS, TASK_CARD_CHOSEN_CLASS, TASK_DRAG_START } from '~/lib/task-gestures'
import { defaultCreateDestination, readLastCreateProject, taskCreateChoices } from '~/lib/task-create-target'
import tasksPageMixin, { ALL_PROJECTS } from '~/lib/tasks-page-mixin'
import taskActionsMixin from '~/lib/task-actions-mixin'
import taskViewsMixin from '~/lib/task-views-mixin'
import { DUE_FILTER_OPTIONS } from '~/lib/task-due'
import {
  PERSONAL_SPACE,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '~/lib/tasks'
import { splitViewSet } from '~/lib/task-views'
import {
  applyPendingMoves,
  settleMove,
  groupBoardColumns,
  groupTasksByLabel,
  isQuickCreateKey,
  moveAnchors,
  parseTaskFilters,
  sortTasks,
  taskListParams,
} from '~/lib/tasks-view'

const SELECT_CLASS =
  'h-9 rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-8 max-sm:shrink-0 max-sm:rounded-full max-sm:px-3 max-sm:text-xs'

export default {
  name: 'TasksPage',
  components: { VueDraggable },
  mixins: [tasksPageMixin, taskViewsMixin, taskActionsMixin],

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
      // Moves in flight by task id: { status, beforeId, afterId } as dropped, in drop order.
      pendingMoves: {},
      // A layout asked for while a card was being dragged; it runs once the drop is recorded.
      layoutPending: false,
      boardDragDelay: BOARD_TOUCH_DRAG_DELAY_MS,
      chosenClass: TASK_CARD_CHOSEN_CLASS,
      // The project quick-create opens on (picked when it opens).
      createProjectId: '',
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
    /** Projects of the active workspace quick-create may offer (the dialog keeps those with Tasks on). */
    createProjects() {
      return activeProjectStore.context?.projects || []
    },
    /** Quick-create works on a board, and in All projects once its projects are known (Personal is always there). */
    canCreate() {
      if (this.ready) return true
      return this.gate === 'all' && !this.isLoading && !this.error && taskCreateChoices(this.createProjects).length > 0
    },
    createBlockedReason() {
      if (this.gate !== 'all' || this.isLoading || this.canCreate) return ''
      return 'No project in this workspace has Tasks on'
    },
    /** The small line over the title on phones: the project, or the workspace in All projects. */
    mobileContext() {
      if (this.personalPage) return 'Personal'
      if (this.gate === 'all') return activeProjectStore.context?.organization?.name || ''
      return this.project?.name || ''
    },
    sortedTasks() {
      return sortTasks(this.tasks, this.sort.key, this.sort.direction)
    },
    /** The palette's New task (or New personal task here) opens this board's quick-create, like N. */
    paletteCommands() {
      // All projects: the quick actions of its list (X, D, Esc).
      if (this.gate === 'all' && !this.isLoading) {
        return {
          handlers: this.canCreate ? { 'tasks.new': { run: () => this.openCreate('backlog'), shortcut: ['N'] } } : {},
          actions: this.taskActionCommands().map((action) => ({
            ...action,
            run: () => this.runAllProjects(action.id),
          })),
        }
      }
      if (!this.ready) return {}
      const handler = { run: () => this.openCreate('backlog'), shortcut: ['N'] }
      return {
        handlers: { [this.isPersonal ? 'tasks.new-personal' : 'tasks.new']: handler },
        actions: this.filters.layout === 'timeline' ? [] : this.taskActionCommands(),
      }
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
      this.clearTaskSelection()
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
      this.clearTaskSelection()
    },
    // Changes announced while the board was loading are read once it shows, and a waiting `?new=1` opens.
    ready(value) {
      if (value) this.runPendingRefresh()
      this.openCreateFromQuery()
    },
    // All projects: `?new=1` opens quick-create once its projects are known.
    canCreate() {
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
      this.pendingMoves = {}
      // Quick actions of the board the page left: their answers are dropped and no longer hold back this board's reads.
      this.resetTaskWrites()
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
      if (this.dragging || this.movesInFlight > 0 || this.taskWritesInFlight > 0) {
        this.refreshPending = true
        return false
      }
      this.tasks = list
      this.layoutColumns()
      this.pruneTaskSelection()
      return true
    },

    runPendingRefresh() {
      if (!this.refreshPending || this.dragging || this.movesInFlight > 0 || this.taskWritesInFlight > 0) return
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
      if (this.dragging || this.movesInFlight > 0 || this.taskWritesInFlight > 0) {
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
      if (!this.canCreate) return
      this.createStatus = status
      // The open project; in All projects the last project a task was created in (else the first one).
      this.createProjectId = defaultCreateDestination({
        current: this.gate === 'all' ? null : this.project.id,
        choices: taskCreateChoices(this.createProjects),
        lastUsed: readLastCreateProject(),
      })
      this.showCreate = true
    },

    openCreateFromQuery() {
      if (!this.canCreate || this.$route.query.new !== '1' || this.$route.path !== this.boardPath) return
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

    async onCreated(task) {
      // All projects re-reads at once: realtime may not cover every project (subscriptions are capped).
      if (this.gate === 'all') await this.$refs.allProjects?.refresh()
      else if (this.ready && this.ownsTask(task)) await this.fetchTasks()
    },

    onDragStart() {
      // Responses arriving from now on are held back (applyTasks) until the move settles.
      this.dragging = true
      // A card held for its long press is being dragged after all: no sheet.
      window.dispatchEvent(new CustomEvent(TASK_DRAG_START))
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
        this.flushLayout()
        this.runPendingRefresh()
        return
      }
      const moved = column[index]
      const original = this.tasks.find((task) => task.id === moved.id)
      // A quick action on this card is still being written: this drop would start from values not yet saved.
      const claimed = this.claimTasks([moved])
      if (!claimed.length) {
        this.layoutColumns()
        this.runPendingRefresh()
        return
      }
      const claimEpoch = this.taskWriteEpoch
      const anchors = moveAnchors(column, index)
      // The list keeps the saved tasks; moves in flight are replayed on top in drop order, so a board laid out again
      // meanwhile (another move answered) shows every card where it was dropped.
      this.pendingMoves = { ...this.pendingMoves, [moved.id]: { status: toStatus, ...anchors } }
      // A layout put off while this card was being dragged runs now that its drop is recorded.
      this.flushLayout()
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
        // The saved task goes into the list and the board is laid out from it (the card being dragged now, if any,
        // keeps its indices: the layout waits for its drop). Its drop stays in the replay while an earlier move is
        // still in flight, so cards keep the order they were dropped in.
        this.pendingMoves = settleMove(this.pendingMoves, moved.id, 'answered')
        this.tasks = this.tasks.map((task) => (task.id === updated.id ? updated : task))
        this.layoutColumns()
      } catch (err) {
        // Not for a move from a project the page has since left.
        if (epoch === this.moveEpoch) {
          const status = apiErrorStatus(err) || 0
          if (status >= 400 && status < 500) {
            // Refused: nothing changed, the card goes back to where it was.
            toast.error(apiErrorMessage(err, 'Could not move the task'))
            this.pendingMoves = settleMove(this.pendingMoves, moved.id, 'dropped')
            this.layoutColumns()
          } else if (original) {
            // No usable answer: the move may have landed. The card stays where it was dropped and locked until its
            // saved state is read back (which replaces it and drops the pending move).
            this.markUncertain([original])
          }
        }
        failed = true
      } finally {
        this.releaseTasks(claimed, claimEpoch)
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

    /** Board columns from the list, with every move still in flight placed where it was dropped. */
    layoutColumns() {
      // Sortable is moving entries of these arrays: a new layout now would change what its indices point at.
      if (this.dragging) {
        this.layoutPending = true
        return
      }
      this.layoutPending = false
      this.columns = applyPendingMoves(groupBoardColumns(this.tasks.map((task) => ({ ...task }))), this.pendingMoves)
    },

    flushLayout() {
      if (this.layoutPending) this.layoutColumns()
    },

    /** A task read back after an unconfirmed write is shown as saved: its drop leaves the replay. */
    taskActionsSettled(ids) {
      for (const id of ids) this.forgetPendingMove(id)
      this.layoutColumns()
    },

    forgetPendingMove(id) {
      if (!this.pendingMoves[id]) return
      this.pendingMoves = Object.fromEntries(Object.entries(this.pendingMoves).filter(([key]) => key !== id))
    },

    /** A palette quick action while All projects is shown: its list holds the tasks and the selection. */
    runAllProjects(id) {
      const list = this.$refs.allProjects
      const action = list?.taskActionCommands().find((item) => item.id === id)
      if (action) action.run()
    },

    // Quick actions (lib/task-actions-mixin.ts) on this board. Only tasks of the space shown are touched, so an
    // answer for a project the page has left never lands on the new one.
    ownsTask(task) {
      return Boolean(this.project) && (task.projectId ?? PERSONAL_SPACE) === this.project.id
    },
    taskActionsList() {
      return this.ready ? this.tasks : []
    },
    taskActionsReplace(changed) {
      const byId = new Map(changed.filter((task) => this.ownsTask(task)).map((task) => [task.id, task]))
      if (!byId.size) return
      // A task read back from the server (an unconfirmed move) is shown as saved, not as dropped.
      for (const id of byId.keys())
        if (!this.isTaskPending({ id }) || this.uncertainTasks[id]) this.forgetPendingMove(id)
      this.tasks = this.tasks.map((task) => byId.get(task.id) || task)
      this.layoutColumns()
    },
    taskActionsRemove(ids) {
      this.tasks = this.tasks.filter((task) => !ids.includes(task.id))
      this.layoutColumns()
    },
    taskActionsInsert(restored) {
      const mine = restored.filter((task) => this.ownsTask(task) && !this.tasks.some((item) => item.id === task.id))
      if (!mine.length) return
      this.tasks = [...this.tasks, ...mine]
      this.layoutColumns()
    },
    taskActionsBegin() {
      this.taskWritesInFlight++
      this.taskRefreshWanted = true
      // Reads started before the write would show the old state: dropped, and one refresh runs at the end.
      this.listRequest++
    },
    taskActionsRefresh() {
      this.refreshPending = false
      this.onTasksRealtimeChange()
    },
    /** Right-click on a list row opens the action sheet; on the title link the browser's own menu stays. */
    onRowContextMenu(event, task) {
      if (this.selectMode || event.target?.closest?.('a')) return
      event.preventDefault()
      this.openTaskActions(task)
    },
    /** Pull to refresh: the board's quiet refetch. */
    pullRefresh() {
      return this.onTasksRealtimeChange()
    },
    taskActionsActive() {
      return this.ready && !this.showCreate && !this.dragging && this.filters.layout !== 'timeline'
    },
  },
}
</script>
