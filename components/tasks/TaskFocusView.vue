<template>
  <!-- My focus (Stage 12E): capture, the summary line, then what to do next, group by group. -->
  <div class="flex flex-col gap-3" data-testid="task-focus">
    <!-- Quick add: @person, #project, !priority and a due date are read from the line (lib/task-capture.ts). -->
    <div class="flex flex-col gap-1.5">
      <form class="flex gap-2" data-testid="task-capture" @submit.prevent="capture">
        <TaskCaptureInput
          v-model="captureText"
          :people="captureContext.people"
          :projects="captureContext.projects"
          placeholder="Add a task… try “@Ruben order screws #project friday”"
          :disabled="capturing"
          testid="task-capture-input"
        />
        <Button type="submit" class="h-9" :disabled="capturing || !captureText.trim()" data-testid="task-capture-add">
          Add
        </Button>
      </form>
      <TaskCapturePreview
        v-if="captureShowPreview"
        :capture="captured"
        :destination-kind="captureDestinationNow.kind"
        :destination-label="captureDestinationText"
        :today="today"
      />
    </div>

    <!-- The counts wrap among themselves; Plan my day stays on their first line, at the end. -->
    <div class="flex items-start gap-3">
      <div
        class="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground"
        data-testid="task-focus-summary"
      >
        <span
          ><b class="font-semibold text-foreground">{{ summary.inProgress }}</b> in progress</span
        >
        <span
          ><b class="font-semibold text-foreground">{{ summary.ready }}</b> ready</span
        >
        <span
          ><b class="font-semibold text-foreground">{{ summary.waiting }}</b> waiting</span
        >
        <span
          ><b class="font-semibold text-foreground">{{ summary.blocked }}</b> blocked</span
        >
        <span
          ><b class="font-semibold text-foreground">{{ summary.dueThisWeek }}</b> due this week</span
        >
      </div>
      <Button
        size="sm"
        variant="outline"
        class="h-7 shrink-0 px-2 text-xs"
        :disabled="picksLoading"
        data-testid="task-plan-day-open"
        @click="openPlanDay"
      >
        <Icon name="lucide:list-checks" class="mr-1 h-3.5 w-3.5" />
        Plan my day
      </Button>
    </div>
    <p v-if="extrasError" class="text-xs text-destructive" data-testid="task-focus-error">
      {{ extrasError }}
      <button type="button" class="ml-1 font-medium underline" @click="loadExtras({ suggestions: true })">Retry</button>
    </p>

    <div class="border-t max-sm:-mx-4" data-testid="task-focus-groups">
      <template v-for="group in groupsBefore" :key="group.id">
        <TaskFocusGroupHeader
          :group="group"
          :collapsed="Boolean(collapsed[group.id])"
          @toggle="toggleGroup(group.id)"
        />
        <template v-if="!collapsed[group.id]">
          <p
            v-if="!group.tasks.length"
            class="px-4 py-2 text-sm text-muted-foreground"
            :data-testid="`task-focus-empty-${group.id}`"
          >
            {{ group.empty }}
          </p>
          <!-- mx-0: this list already runs edge to edge on phones. -->
          <TaskGroupedList
            v-else
            class="max-sm:mx-0!"
            v-bind="listProps"
            :groups="[{ id: group.id, label: '', tasks: group.tasks }]"
            v-on="listEvents"
          />
        </template>
      </template>

      <template v-if="suggestionsLoading && !shownSuggestions.length">
        <div class="space-y-2 px-4 py-3" data-testid="task-suggestions-loading">
          <Skeleton v-for="n in 2" :key="n" class="h-10 w-full" />
        </div>
      </template>
      <template v-else-if="shownSuggestions.length">
        <TaskFocusGroupHeader
          :group="{ id: 'suggested', label: 'Suggested for you', hint: 'Each one says why', tasks: shownSuggestions }"
          :collapsed="Boolean(collapsed.suggested)"
          @toggle="toggleGroup('suggested')"
        />
        <TaskSuggestionList
          v-if="!collapsed.suggested"
          :suggestions="shownSuggestions"
          :projects="projects"
          :busy="busySuggestion"
          :current-key="currentKey"
          @open="$emit('open', $event)"
          @today="addToday"
          @take="takeIt"
          @not-now="notNow"
        />
      </template>

      <template v-for="group in groupsAfter" :key="group.id">
        <TaskFocusGroupHeader
          :group="group"
          :collapsed="Boolean(collapsed[group.id])"
          @toggle="toggleGroup(group.id)"
        />
        <TaskGroupedList
          v-if="!collapsed[group.id]"
          class="max-sm:mx-0!"
          v-bind="listProps"
          :groups="[{ id: group.id, label: '', tasks: group.tasks }]"
          v-on="listEvents"
        />
      </template>
    </div>

    <TaskPlanDayDialog
      v-model:open="planDayOpen"
      :sections="planSections"
      :preselected="planPreselected"
      :saving="planSaving"
      @set="setToday"
    />
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { captureDestination, captureHasTags, parseCapture } from '~/lib/task-capture'
import { createCapturedTask, destinationLabel, loadCaptureContext } from '~/lib/task-capture-context'
import {
  doneWeekStart,
  focusGroups,
  focusSuggestions,
  focusSummary,
  planDayPreselect,
  planDaySections,
} from '~/lib/task-focus'
import { shortDate } from '~/lib/task-suggestions'
import { todayInZone } from '~/lib/task-timeline'

/** Groups shown above Suggested for you; the rest (Backlog, Done this week) below it. */
const BEFORE_SUGGESTED = ['today', 'now', 'ready', 'waiting', 'blocked']
const EXTRAS_DEBOUNCE_MS = 400
/** Suggestions are computed from many tasks: read again at most this often after list changes (with a trailing read). */
const SUGGESTIONS_THROTTLE_MS = 10_000

/**
 * My focus, the default view of My tasks (Stage 12E). `tasks` are the page's open tasks (mine, with the view's
 * filters); this view reads today's picks, Done this week and the suggestions itself, after every list change. Rows
 * are the page's `TaskGroupedList` rows, so opening, Done, select and the actions work as in any list.
 */
export default {
  name: 'TaskFocusView',
  props: {
    tasks: { type: Array, required: true },
    projects: { type: Array, default: () => [] },
    /** The view's project filter: Done this week follows it. */
    projectFilter: { type: String, default: '' },
    userId: { type: String, default: '' },
    taskLink: { type: Function, default: null },
    selectMode: { type: Boolean, default: false },
    selectedIds: { type: Array, default: () => [] },
    currentKey: { type: String, default: '' },
    currentSpace: { type: String, default: '' },
    rowActions: { type: String, default: 'always' },
  },
  emits: ['open', 'open-full', 'toggle-done', 'select', 'actions', 'assign', 'done', 'changed', 'order'],
  data() {
    return {
      captureText: '',
      capturing: false,
      // People and projects the quick-add tags match (loaded on mount; tags stay text until they arrive).
      captureContext: { organizationId: null, meId: null, people: [], projects: [] },
      picks: [],
      picksLoading: true,
      doneThisWeek: [],
      suggestions: [],
      suggestionsLoading: true,
      extrasError: '',
      extrasRequest: 0,
      extrasTimer: null,
      suggestionsTimer: null,
      suggestionsRequest: 0,
      suggestionsAt: 0,
      busySuggestion: '',
      collapsed: {},
      planDayOpen: false,
      planSaving: false,
      today: todayInZone(),
    }
  },
  computed: {
    captured() {
      return parseCapture(this.captureText, this.today, {
        people: this.captureContext.people,
        projects: this.captureContext.projects,
        meId: this.userId,
      })
    },
    captureDestinationNow() {
      return captureDestination(this.captured, { meId: this.userId, projects: this.captureContext.projects })
    },
    captureDestinationText() {
      return destinationLabel(this.captureDestinationNow, this.captureContext)
    },
    captureShowPreview() {
      return Boolean(this.captureText.trim()) && (captureHasTags(this.captured) || this.captured.unresolved.length > 0)
    },
    groups() {
      return focusGroups(this.tasks, { picks: this.picks, doneThisWeek: this.doneThisWeek })
    },
    groupsBefore() {
      return this.groups.filter((group) => BEFORE_SUGGESTED.includes(group.id))
    },
    groupsAfter() {
      return this.groups.filter((group) => !BEFORE_SUGGESTED.includes(group.id))
    },
    /** Suggested for you without tasks one of the groups already shows. */
    shownSuggestions() {
      return focusSuggestions(this.suggestions, this.groups)
    },
    summary() {
      // Picks still count where they belong (a picked task in progress is in progress).
      const open = [...this.tasks]
      for (const pick of this.picks) if (pick.status !== 'done' && !open.some((t) => t.id === pick.id)) open.push(pick)
      return focusSummary(open, this.today)
    },
    planSections() {
      const mine = [...this.tasks, ...this.picks.filter((pick) => !this.tasks.some((t) => t.id === pick.id))]
      return planDaySections(mine, this.suggestions, this.today, shortDate, this.picks)
    },
    planPreselected() {
      return planDayPreselect(this.planSections, this.picks)
    },
    listProps() {
      return {
        taskLink: this.taskLink,
        projects: this.projects,
        showProject: true,
        quickDone: true,
        selectMode: this.selectMode,
        selectedIds: this.selectedIds,
        currentKey: this.currentKey,
        currentSpace: this.currentSpace,
        rowActions: this.rowActions,
      }
    },
    /** Every row in the order shown (suggestions included). */
    displayOrder() {
      return [
        ...this.groupsBefore.filter((g) => !this.collapsed[g.id]).flatMap((g) => g.tasks),
        ...(this.collapsed.suggested ? [] : this.shownSuggestions.map((item) => item.task)),
        ...this.groupsAfter.filter((g) => !this.collapsed[g.id]).flatMap((g) => g.tasks),
      ]
    },
    listEvents() {
      const pass = (name) => (payload) => this.$emit(name, payload)
      return {
        open: pass('open'),
        'open-full': pass('open-full'),
        'toggle-done': pass('toggle-done'),
        select: pass('select'),
        actions: pass('actions'),
        assign: pass('assign'),
        done: pass('done'),
      }
    },
  },
  watch: {
    // The page re-read its list (a change here, realtime, another filter): the picks and suggestions follow.
    tasks() {
      clearTimeout(this.extrasTimer)
      this.extrasTimer = setTimeout(() => this.loadExtras(), EXTRAS_DEBOUNCE_MS)
    },
    projectFilter() {
      this.loadExtras()
    },
    // The page's arrow keys and the task modal step through the rows in the order shown here.
    displayOrder: {
      immediate: true,
      handler(order) {
        this.$emit('order', order)
      },
    },
  },
  mounted() {
    this.loadExtras()
    this.loadCapturePeople()
  },
  beforeUnmount() {
    clearTimeout(this.extrasTimer)
    clearTimeout(this.suggestionsTimer)
    this.extrasRequest++
  },
  methods: {
    toggleGroup(id) {
      this.collapsed = { ...this.collapsed, [id]: !this.collapsed[id] }
    },

    /**
     * Today's picks, Done this week and the suggestions; failures keep what is shown and say so. Every list change
     * (the person's own writes and realtime changes by others) reads them again. Suggestions are computed on the
     * server from many tasks, so they are read at most every 10 s: a change inside that window schedules one read at
     * its end instead of being dropped. `suggestions: true` reads them now (after the person's own suggestion actions).
     */
    async loadExtras(options = {}) {
      clearTimeout(this.extrasTimer)
      const request = ++this.extrasRequest
      this.today = todayInZone()
      const today = this.today
      const wait = SUGGESTIONS_THROTTLE_MS - (Date.now() - this.suggestionsAt)
      const withSuggestions = options.suggestions !== false && (options.suggestions === true || wait <= 0)
      if (withSuggestions) {
        clearTimeout(this.suggestionsTimer)
        this.suggestionsTimer = null
        // Its own request: a newer loadExtras that skips suggestions (throttled) must not drop this answer.
        this.loadSuggestions()
      } else if (options.suggestions !== false && !this.suggestionsTimer) {
        this.suggestionsTimer = setTimeout(() => {
          this.suggestionsTimer = null
          this.loadSuggestions()
        }, wait)
      }
      // Midnight here, six days ago, as an instant (Done this week in the person's own days).
      const weekStart = new Date(`${doneWeekStart(today)}T00:00:00`).toISOString()
      const doneQuery = {
        status: 'done',
        assignee: 'mine',
        completedFrom: weekStart,
        sort: 'updated',
        limit: '50',
        ...(this.projectFilter ? { project: this.projectFilter } : {}),
      }
      const results = await Promise.allSettled([
        $fetch('/api/tasks/day', { query: { day: today } }),
        $fetch('/api/tasks/list', { query: doneQuery }),
      ])
      if (request !== this.extrasRequest) return
      const [picks, done] = results
      if (picks.status === 'fulfilled') this.picks = picks.value?.data?.tasks || []
      if (done.status === 'fulfilled') this.doneThisWeek = done.value?.data?.tasks || []
      this.picksLoading = false
      const failed = results.find((result) => result.status === 'rejected')
      this.extrasError = failed ? apiErrorMessage(failed.reason, 'Could not load your day') : ''
    },

    /**
     * Suggested for you. My focus already lists every open task of yours in a group, so it asks only for tasks of
     * others (`exclude=mine`): the server's cap of 6 then fills with those instead of tasks hidden here.
     */
    async loadSuggestions() {
      const today = todayInZone()
      const request = ++this.suggestionsRequest
      this.suggestionsAt = Date.now()
      try {
        const response = await $fetch('/api/tasks/suggestions', { query: { today, exclude: 'mine' } })
        if (request !== this.suggestionsRequest) return
        this.suggestions = response?.data?.suggestions || []
      } catch (err) {
        // Kept as shown; Retry (or the next list change) reads them again.
        if (request !== this.suggestionsRequest) return
        this.suggestionsAt = 0
        this.extrasError = apiErrorMessage(err, 'Could not load suggestions')
      } finally {
        if (request === this.suggestionsRequest) this.suggestionsLoading = false
      }
    },

    async loadCapturePeople() {
      try {
        this.captureContext = await loadCaptureContext((url, options) => $fetch(url, options))
      } catch {
        // Without them tags stay text and the task is added to Personal, as before.
      }
    },

    async capture() {
      const text = this.captureText.trim()
      if (!text || this.capturing) return
      this.capturing = true
      try {
        // This workspace's people and projects (cached; still loading on a quick first Add). A line with tags is
        // not added without them; a plain line goes to Personal as before.
        try {
          this.captureContext = await loadCaptureContext((url, options) => $fetch(url, options))
        } catch (err) {
          if (/(^|\s)[@#]/.test(text)) throw err
        }
        // The line as parsed when Add was pressed.
        const captured = parseCapture(text, todayInZone(), {
          people: this.captureContext.people,
          projects: this.captureContext.projects,
          meId: this.userId,
        })
        const created = await createCapturedTask((url, options) => $fetch(url, options), captured, {
          ...this.captureContext,
          meId: this.userId || this.captureContext.meId,
        })
        this.captureText = ''
        const details = [
          ...captured.assignees.filter((person) => person.userId !== this.userId).map((person) => person.name),
          captured.dueDate ? `due ${shortDate(captured.dueDate)}` : '',
        ].filter(Boolean)
        const where = destinationLabel(created.destination, this.captureContext)
        toast.success(
          `Added ${created.key || 'the task'} to ${where}${details.length ? ` · ${details.join(' · ')}` : ''}`
        )
        if (created.destination.kind === 'workspace') this.loadCapturePeople()
        this.$emit('changed')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the task'))
      } finally {
        this.capturing = false
      }
    },

    async pick(taskId) {
      const response = await $fetch('/api/tasks/day/picks', { method: 'POST', body: { day: todayInZone(), taskId } })
      this.picks = response?.data?.tasks || this.picks
      this.suggestions = this.suggestions.filter((item) => item.task.id !== taskId)
    },

    async addToday(item) {
      this.busySuggestion = item.task.id
      try {
        await this.pick(item.task.id)
        toast.success(`${item.task.key} is on Today`)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add it to Today'))
      } finally {
        this.busySuggestion = ''
      }
    },

    /** Take it: assign me (only while nobody is on it), then put it on Today. */
    async takeIt(item) {
      const task = item.task
      if (!this.userId || !task.projectId) return
      this.busySuggestion = task.id
      try {
        try {
          await $fetch(`/api/tasks/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.key)}`, {
            method: 'PATCH',
            body: { addAssigneeIds: [this.userId], expectAssigned: 'none' },
          })
        } catch (err) {
          const taken = err?.data?.data?.error?.code === 'ASSIGNEES_CHANGED'
          toast.error(taken ? 'Someone took it already' : apiErrorMessage(err, 'Could not take the task'))
          this.loadExtras({ suggestions: true })
          return
        }
        // It is yours now, whatever Today says.
        this.$emit('changed')
        try {
          await this.pick(task.id)
          toast.success(`${task.key} is yours and on Today`)
        } catch (err) {
          toast.error(apiErrorMessage(err, `${task.key} is yours, but could not be added to Today`))
        }
      } finally {
        this.busySuggestion = ''
      }
    },

    async notNow(item) {
      this.busySuggestion = item.task.id
      try {
        await $fetch('/api/tasks/suggestions/dismiss', {
          method: 'POST',
          body: { taskId: item.task.id, reasonKey: item.reasonKey },
        })
        // A read that started before the dismissal was stored would bring it back: its answer is dropped.
        this.suggestionsRequest++
        this.suggestions = this.suggestions.filter((entry) => entry.task.id !== item.task.id)
        toast('Hidden. It comes back if something changes.')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not hide the suggestion'))
      } finally {
        this.busySuggestion = ''
      }
    },

    openPlanDay() {
      this.today = todayInZone()
      this.planDayOpen = true
    },

    async setToday(ids) {
      this.planSaving = true
      try {
        const response = await $fetch('/api/tasks/day', { method: 'PUT', body: { day: todayInZone(), taskIds: ids } })
        this.picks = response?.data?.tasks || []
        this.collapsed = { ...this.collapsed, today: false }
        this.planDayOpen = false
        toast.success(ids.length ? `Today: ${ids.length} task${ids.length === 1 ? '' : 's'}` : 'Today is cleared')
        this.loadExtras({ suggestions: true })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not set today'))
      } finally {
        this.planSaving = false
      }
    },
  },
}
</script>
