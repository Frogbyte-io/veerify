<template>
  <PageContainer width="narrow" data-testid="task-page">
    <PageHeader :title="task ? task.key : routeKey" :back-to="backTo" back-label="Back to tasks">
      <template #actions>
        <Button
          variant="outline"
          class="text-destructive"
          :disabled="!task || busy"
          data-testid="task-delete"
          @click="openDelete"
        >
          <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
          Delete
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="grid gap-6 md:grid-cols-[minmax(0,1fr)_240px]">
      <div class="space-y-4">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-48 w-full" />
      </div>
      <div class="space-y-3">
        <Skeleton v-for="n in 5" :key="n" class="h-9 w-full" />
      </div>
    </div>

    <Card v-else-if="notFound" data-testid="task-not-found">
      <CardContent class="space-y-3 py-10 text-center">
        <p class="font-medium">Task not found</p>
        <p class="text-sm text-muted-foreground">
          {{ routeKey }} does not exist, was deleted, or is in a project you cannot open.
        </p>
        <Button as-child variant="outline">
          <NuxtLink to="/tasks">Go to tasks</NuxtLink>
        </Button>
      </CardContent>
    </Card>

    <TaskProjectGate
      v-else-if="gate || error || !task"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="bootstrap()"
    />

    <div v-else class="grid gap-6 md:grid-cols-[minmax(0,1fr)_240px]">
      <div class="min-w-0 space-y-4">
        <Input
          v-model="draft.title"
          class="h-11 text-lg font-semibold"
          maxlength="300"
          aria-label="Title"
          data-testid="task-title"
          @keydown.enter.prevent="$event.target.blur()"
          @blur="saveTitle"
        />
        <div class="space-y-1">
          <Label for="task-description">Description</Label>
          <TaskMentionTextarea
            id="task-description"
            v-model="draft.description"
            :members="members"
            textarea-class="min-h-[240px]"
            placeholder="Add details, steps or acceptance criteria (markdown). Type @ to mention someone."
            testid="task-description"
            @blur="saveDescription"
          />
          <TaskMentionText
            v-if="descriptionHasMentions"
            class="rounded-md bg-muted/40 p-2 text-muted-foreground"
            :text="task.description"
            :members="members"
            data-testid="task-description-preview"
          />
        </div>
        <TaskFeedbackLinks
          ref="feedback"
          :api="taskApi"
          :project-id="project.id"
          :project-slug="project.slug"
          :task-status="task.status"
          @changed="refreshActivity"
        />
        <TaskLinks ref="links" :api="taskApi" />
        <TaskComments ref="comments" :api="taskApi" :members="members" :can-manage="isAdmin" />
        <TaskActivity ref="activity" :api="taskApi" :members="members" />
      </div>

      <aside class="space-y-4 text-sm">
        <label class="block space-y-1">
          <span class="text-xs text-muted-foreground">Status</span>
          <select
            :value="task.status"
            :class="selectClass"
            data-testid="task-status"
            @change="save({ status: $event.target.value })"
          >
            <option v-for="option in statuses" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <label class="block space-y-1">
          <span class="text-xs text-muted-foreground">Type</span>
          <select
            :value="task.type"
            :class="selectClass"
            data-testid="task-type"
            @change="save({ type: $event.target.value })"
          >
            <option v-for="option in types" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <label class="block space-y-1">
          <span class="text-xs text-muted-foreground">Priority</span>
          <select
            :value="task.priority"
            :class="selectClass"
            data-testid="task-priority"
            @change="save({ priority: $event.target.value })"
          >
            <option v-for="option in priorities" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="block space-y-1">
          <span class="text-xs text-muted-foreground">Epic</span>
          <select
            :value="task.epicId || ''"
            :class="selectClass"
            :disabled="epicSaving"
            data-testid="task-epic"
            @change="saveEpic($event.target.value || null)"
          >
            <option value="">No epic</option>
            <option v-if="task.epic && !epics.some((epic) => epic.id === task.epicId)" :value="task.epicId">
              {{ task.epic.key }} {{ task.epic.title }}
            </option>
            <option v-for="epic in epics" :key="epic.id" :value="epic.id">{{ epic.key }} {{ epic.title }}</option>
          </select>
        </label>
        <div class="space-y-1">
          <span class="text-xs text-muted-foreground">Assignees</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="person in assigneeChoices"
              :key="person.userId"
              type="button"
              :disabled="busy"
              :aria-pressed="isAssigned(person.userId)"
              :class="[
                'rounded-full border px-2.5 py-1 text-xs transition-colors',
                isAssigned(person.userId)
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              ]"
              :data-testid="`task-assignee-${person.userId}`"
              @click="toggleAssignee(person.userId)"
            >
              {{ person.name }}
            </button>
            <span v-if="!assigneeChoices.length" class="text-xs text-muted-foreground">No members to assign</span>
          </div>
        </div>
        <p class="border-t pt-4 text-xs text-muted-foreground" data-testid="task-created">
          Created by {{ memberName(task.createdByUserId) || 'someone' }} · {{ formatDate(task.createdAt) }}
          <span v-if="task.completedAt" class="block">Done {{ formatDate(task.completedAt) }}</span>
        </p>
      </aside>
    </div>

    <Dialog :open="showDelete" @update:open="showDelete = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete task</DialogTitle>
          <DialogDescription>Delete {{ deleteTarget?.key }} "{{ deleteTarget?.title }}"?</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDelete = false">Cancel</Button>
          <Button variant="destructive" :disabled="busy" data-testid="task-delete-confirm" @click="remove">
            <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <TaskQuickCreateDialog
      v-if="project && task"
      v-model:open="showCreate"
      :project-id="project.id"
      :members="members"
      :epics="epics"
      @created="onCreated"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import tasksPageMixin from '~/lib/tasks-page-mixin'
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '~/lib/tasks'
import {
  finishFieldSave,
  isQuickCreateKey,
  mergeTaskDrafts,
  planFieldSave,
  reconcileDraftField,
} from '~/lib/tasks-view'
import { parseMentions } from '~/lib/task-mentions'

const TEXT_FIELDS = ['title', 'description']

// Task PATCHes run one at a time, in the order made, across visits to the page: a save still queued
// when the user leaves and reopens a task reaches the server before the newer one, and before the reopened
// page reads the task.
let patchQueue = Promise.resolve()

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export default {
  name: 'TaskPage',
  mixins: [tasksPageMixin],

  data() {
    return {
      task: null,
      taskId: null,
      notFound: false,
      deleting: false,
      // Text field saves (lib/tasks-view.ts planFieldSave) and the read/write ordering for refetches.
      fieldSaves: { title: { sending: null, queued: null }, description: { sending: null, queued: null } },
      savesInFlight: 0,
      writeVersion: 0,
      // Bumped by every task read: only the newest read is shown.
      readRequest: 0,
      refreshPending: false,
      showDelete: false,
      showCreate: false,
      // The epic select waits for its save, so the last pick is the one stored.
      epicSaving: false,
      // The task the open delete dialog is about, fixed when it opened.
      deleteTarget: null,
      // Bumped when the page switches to another task in place: answers for the old one are dropped.
      taskEpoch: 0,
      // Text edits still queued behind a save when the page left their task, by that task's epoch.
      detachedQueues: {},
      draft: { title: '', description: '' },
      selectClass: SELECT_CLASS,
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
    }
  },

  computed: {
    busy() {
      return this.deleting || this.savesInFlight > 0
    },
    taskApi() {
      return this.task ? this.tasksApi(`/${this.task.id}`) : ''
    },
    descriptionHasMentions() {
      return parseMentions(this.task?.description || '').length > 0
    },
    routeKey() {
      return String(this.$route.params.key || '').toUpperCase()
    },
    /** Back to the view the task was opened from (with its filters), else the board. */
    backTo() {
      const from = this.$route.query.from
      return typeof from === 'string' && /^\/tasks(\?|$)/.test(from) ? from : '/tasks'
    },
    /** Members, plus assignees who are no longer listed so they can still be removed. */
    assigneeChoices() {
      const choices = this.members.map((m) => ({ userId: m.userId, name: m.name }))
      for (const person of this.task?.assignees || []) {
        if (!choices.some((c) => c.userId === person.id)) choices.push({ userId: person.id, name: person.name })
      }
      return choices
    },
  },

  watch: {
    /**
     * Same path, other `?project=`: the page is not remounted (pages are keyed by path), so drop the old
     * task and load the one the URL now names.
     */
    '$route.query.project'(next, previous) {
      if (next === previous || !this.$route.path.startsWith('/tasks/')) return
      this.detachTask()
      this.task = null
      this.taskId = null
      this.notFound = false
      this.draft = { title: '', description: '' }
      this.fieldSaves = { title: { sending: null, queued: null }, description: { sending: null, queued: null } }
      this.savesInFlight = 0
      this.refreshPending = false
      this.epicSaving = false
      this.showDelete = false
      this.deleting = false
      this.deleteTarget = null
      this.bootstrap()
    },
  },

  created() {
    useHead({ title: this.routeKey || 'Task' })
  },

  mounted() {
    document.addEventListener('keydown', this.onKeydown)
  },

  beforeUnmount() {
    document.removeEventListener('keydown', this.onKeydown)
    // Leaving the page: a delete or save still in flight must not toast, navigate or touch state.
    this.detachTask()
  },

  methods: {
    /** Called by the mixin before loading: the task may belong to another project of the workspace. */
    async resolveWantedProjectId() {
      this.notFound = false
      // A link that names the project (e.g. from a feedback post of another workspace) is looked up there:
      // the same key in the active workspace may be another task.
      const project = this.$route.query.project
      // A lookup for a task the page has since left writes nothing (its bootstrap is stale too).
      const epoch = this.taskEpoch
      try {
        if (typeof project === 'string' && project) {
          // As typed: the server matches keys in any case, and ids are case-sensitive.
          const ref = encodeURIComponent(String(this.$route.params.key || ''))
          const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(project)}/${ref}`)
          if (epoch !== this.taskEpoch) return null
          this.taskId = response.data.id
          return response.data.projectId
        }
        const response = await $fetch(`/api/tasks/resolve/${encodeURIComponent(this.routeKey)}`)
        if (epoch !== this.taskEpoch) return null
        this.taskId = response.data.taskId
        return response.data.projectId
      } catch (err) {
        if (epoch !== this.taskEpoch) return null
        if (apiErrorStatus(err) === 404 || (project && apiErrorStatus(err) === 403)) {
          this.notFound = true
          return null
        }
        throw err
      }
    },

    async loadTasksData() {
      if (this.notFound) return
      await Promise.all([this.fetchTask(), this.loadMembers(), this.loadEpics()])
    },

    async fetchTask() {
      // A read that overlaps a save may carry older values: drop it and read again once saves settle.
      const version = this.writeVersion
      const request = ++this.readRequest
      const epoch = this.taskEpoch
      try {
        // A save still queued from an earlier visit to the page reaches the server first (see patchQueue).
        await patchQueue
        const response = await $fetch(this.tasksApi(`/${this.taskId}`))
        if (request !== this.readRequest || epoch !== this.taskEpoch) return
        if (version !== this.writeVersion || this.savesInFlight > 0) {
          // Read again: now if nothing is being typed or saved, else when that ends.
          this.refreshPending = true
          this.runPendingRefresh()
          return
        }
        this.applyTask(response.data)
      } catch (err) {
        if (request !== this.readRequest || epoch !== this.taskEpoch) return
        if (apiErrorStatus(err) === 404) this.notFound = true
        else throw err
      }
    },

    /**
     * Shows a stored task. `sent` holds the text fields this response saved and the values sent: such a
     * draft takes the saved value only if it still holds what was sent. Other drafts change only when
     * untouched and not being saved.
     */
    applyTask(task, sent = {}) {
      if (!this.task) {
        this.draft = { title: task.title, description: task.description }
        this.task = task
        return
      }
      const draft = { ...this.draft }
      for (const field of TEXT_FIELDS) {
        if (field in sent) draft[field] = reconcileDraftField(draft[field], sent[field], task[field])
        else if (this.fieldSaves[field].sending === null) {
          draft[field] = mergeTaskDrafts(this.draft, this.task, task)[field]
        }
      }
      this.draft = draft
      this.task = task
    },

    isEditingText() {
      const active = document.activeElement
      return Boolean(active?.closest?.('[data-testid="task-title"], [data-testid="task-description"]'))
    },

    /** Someone changed a task of the project: refetch now, or once typing and saving are over. */
    async onTasksRealtimeChange() {
      if (!this.ready || !this.task) return
      // Sections keep their own drafts, so they refresh right away.
      for (const name of ['feedback', 'links', 'comments', 'activity']) this.$refs[name]?.load()
      this.loadEpics()
      this.refreshPending = true
      this.runPendingRefresh()
    },

    async runPendingRefresh() {
      if (!this.refreshPending || this.savesInFlight > 0 || this.isEditingText()) return
      this.refreshPending = false
      try {
        await this.fetchTask()
      } catch {
        // Keep what is shown; the next change or a reload tries again.
      }
    },

    /** PATCHes the task. `sent` names the text fields in `body` (see applyTask). */
    async patch(body, sent = {}) {
      if (!this.task) return false
      const epoch = this.taskEpoch
      this.savesInFlight++
      this.writeVersion++
      // One PATCH at a time (see patchQueue): the server keeps the last choice and its response is shown last.
      const url = this.tasksApi(`/${this.task.id}`)
      const previous = patchQueue
      let release
      patchQueue = new Promise((resolve) => (release = resolve))
      try {
        await previous
        const response = await $fetch(url, { method: 'PATCH', body })
        // The page has moved on to another task: this save still happened, on the task it was for.
        if (epoch !== this.taskEpoch) return false
        this.applyTask(response.data, sent)
        this.refreshActivity()
        return true
      } catch (err) {
        if (epoch !== this.taskEpoch) return false
        toast.error(apiErrorMessage(err, 'Could not save the task'))
        // Selects show the stored value again; typed text stays so nothing is lost (blur again to retry).
        this.task = { ...this.task }
        return false
      } finally {
        release()
        if (epoch === this.taskEpoch) {
          this.savesInFlight--
          this.writeVersion++
          this.runPendingRefresh()
        }
      }
    },

    refreshActivity() {
      this.$refs.activity?.load()
    },

    async saveEpic(epicId) {
      const epoch = this.taskEpoch
      this.epicSaving = true
      try {
        await this.save({ epicId })
      } finally {
        // Not for a previous task's save: the current task's may be pending.
        if (epoch === this.taskEpoch) this.epicSaving = false
      }
    },

    save(patch) {
      return this.patch(patch)
    },

    /** Commits a text field: one request per field at a time, the newest value last. */
    commitField(field, value) {
      const planned = planFieldSave(this.fieldSaves[field], value, this.task[field])
      this.fieldSaves[field] = planned.state
      if (planned.send !== null) this.sendField(field, planned.send)
      else this.runPendingRefresh()
    },

    /** Leaves the current task: later answers are ignored, but its queued text edits are still sent. */
    detachTask() {
      const queued = {}
      for (const field of TEXT_FIELDS) {
        if (this.fieldSaves[field].queued !== null) queued[field] = this.fieldSaves[field].queued
      }
      if (Object.keys(queued).length) this.detachedQueues[this.taskEpoch] = queued
      this.taskEpoch++
    },

    async sendField(field, value) {
      const epoch = this.taskEpoch
      const url = this.tasksApi(`/${this.task.id}`)
      const key = this.task.key
      await this.patch({ [field]: value }, { [field]: value })
      if (epoch !== this.taskEpoch) {
        // The page moved on while this was saving: still send the newer edit to the same task; say if it fails.
        const queued = this.detachedQueues[epoch]?.[field]
        if (queued === undefined) return
        this.detachedQueues[epoch] = { ...this.detachedQueues[epoch], [field]: undefined }
        await $fetch(url, { method: 'PATCH', body: { [field]: queued } }).catch((err) => {
          toast.error(apiErrorMessage(err, `Could not save ${key}`))
        })
        return
      }
      const next = finishFieldSave(this.fieldSaves[field])
      this.fieldSaves[field] = next.state
      if (next.send !== null) this.sendField(field, next.send)
    },

    saveTitle() {
      const title = this.draft.title.trim()
      if (!title) {
        this.draft.title = this.fieldSaves.title.queued ?? this.fieldSaves.title.sending ?? this.task.title
        toast.error('Title is required')
        return
      }
      this.draft.title = title
      this.commitField('title', title)
    },

    saveDescription() {
      this.commitField('description', this.draft.description)
    },

    isAssigned(userId) {
      return (this.task?.assignees || []).some((person) => person.id === userId)
    },

    toggleAssignee(userId) {
      const current = this.task.assignees.map((person) => person.id)
      const next = current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]
      this.save({ assigneeIds: next })
    },

    formatDate(value) {
      return value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''
    },

    openDelete() {
      if (!this.task) return
      this.deleteTarget = { id: this.task.id, key: this.task.key, title: this.task.title }
      this.showDelete = true
    },

    async remove() {
      const target = this.deleteTarget
      if (!target) return
      const epoch = this.taskEpoch
      this.deleting = true
      try {
        await $fetch(this.tasksApi(`/${target.id}`), { method: 'DELETE' })
        if (epoch !== this.taskEpoch) return
        toast.success(`${target.key} deleted`)
        this.showDelete = false
        await navigateTo(this.backTo)
      } catch (err) {
        if (epoch === this.taskEpoch) toast.error(apiErrorMessage(err, 'Could not delete the task'))
      } finally {
        if (epoch === this.taskEpoch) this.deleting = false
      }
    },

    onKeydown(event) {
      if (!this.ready || !this.task || this.showCreate || !isQuickCreateKey(event)) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      this.showCreate = true
    },

    /** Another project was picked in the switcher: this task belongs to the old one, so go to the board. */
    async onTasksProjectChanged() {
      if (this.ignoreProjectEvent) return
      // This task belongs to the old project: what is in flight for it is no longer this page's.
      this.detachTask()
      this.showDelete = false
      await navigateTo('/tasks')
    },

    onCreated(task) {
      navigateTo({ path: `/tasks/${task.key}`, query: { from: this.backTo } })
    },
  },
}
</script>
