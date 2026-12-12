<template>
  <PageContainer width="narrow" data-testid="epic-page">
    <PageHeader
      :title="epic ? epic.key : routeKey"
      :back-to="{ path: '/tasks/epics', query: projectQuery }"
      back-label="Back to epics"
    >
      <template #actions>
        <Button
          variant="outline"
          class="text-destructive"
          :disabled="!epic || busy"
          data-testid="epic-delete"
          @click="showDelete = true"
        >
          <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
          Delete
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="space-y-4">
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-32 w-full" />
    </div>

    <Card v-else-if="notFound" data-testid="epic-not-found">
      <CardContent class="space-y-3 py-10 text-center">
        <p class="font-medium">Epic not found</p>
        <Button as-child variant="outline"
          ><NuxtLink :to="{ path: '/tasks/epics', query: projectQuery }">Go to epics</NuxtLink></Button
        >
      </CardContent>
    </Card>

    <TaskProjectGate
      v-else-if="gate || error || !epic"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="bootstrap()"
    />

    <div v-else class="space-y-6">
      <form class="space-y-3" @submit.prevent="save">
        <Input
          v-model="form.title"
          class="h-11 text-lg font-semibold"
          maxlength="200"
          aria-label="Title"
          data-testid="epic-title"
        />
        <Textarea
          v-model="form.description"
          placeholder="What this epic is about (markdown)"
          aria-label="Description"
        />
        <div class="flex flex-wrap items-end gap-3">
          <label class="space-y-1 text-xs text-muted-foreground">
            Status
            <select v-model="form.status" :class="selectClass" data-testid="epic-status">
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </label>
          <label class="space-y-1 text-xs text-muted-foreground">
            Target date
            <Input v-model="form.targetDate" type="date" />
          </label>
          <label class="space-y-1 text-xs text-muted-foreground">
            Area
            <select v-model="form.areaId" :class="selectClass" data-testid="epic-area">
              <option value="">{{ parentAreaName ? `From parent (${parentAreaName})` : 'No area' }}</option>
              <option v-for="area in areas" :key="area.id" :value="area.id">{{ area.name }}</option>
            </select>
          </label>
          <label class="space-y-1 text-xs text-muted-foreground">
            Inside epic
            <select
              v-model="form.parentEpicId"
              :class="selectClass"
              :disabled="Boolean(epic.children.length)"
              :title="epic.children.length ? 'This epic has epics inside it' : ''"
              data-testid="epic-parent"
            >
              <option value="">None (top level)</option>
              <option v-for="choice in parentChoices" :key="choice.id" :value="choice.id">
                {{ choice.key }} {{ choice.title }}
              </option>
            </select>
          </label>
          <Button type="submit" :disabled="busy || !dirty || !form.title.trim()" data-testid="epic-save">Save</Button>
        </div>
      </form>

      <TaskEpicProgress :counts="epic.counts" :total="epic.total" />

      <p v-if="epic.parent" class="text-sm text-muted-foreground" data-testid="epic-parent-link">
        Inside
        <NuxtLink
          :to="{ path: `/tasks/epics/${epic.parent.key}`, query: projectQuery }"
          class="font-medium text-primary hover:underline"
          >{{ epic.parent.key }} {{ epic.parent.title }}</NuxtLink
        >
      </p>

      <section v-if="epic.children.length" class="space-y-2" data-testid="epic-children">
        <h2 class="text-sm font-semibold">Epics inside</h2>
        <NuxtLink
          v-for="child in epic.children"
          :key="child.id"
          :to="{ path: `/tasks/epics/${child.key}`, query: projectQuery }"
          class="flex items-center gap-3 rounded-lg border p-3 text-sm hover:border-primary/50"
          :data-testid="`epic-child-${child.key}`"
        >
          <span class="font-mono text-xs text-muted-foreground">{{ child.key }}</span>
          <span class="truncate">{{ child.title }}</span>
          <Badge v-if="child.status === 'closed'" variant="muted" class="ml-auto shrink-0">Closed</Badge>
        </NuxtLink>
      </section>

      <section class="space-y-2" data-testid="epic-tasks">
        <h2 class="text-sm font-semibold">Tasks</h2>
        <p v-if="!tasks.length" class="text-sm text-muted-foreground">No tasks in this epic yet.</p>
        <div
          v-for="task in tasks"
          :key="task.id"
          class="relative flex items-center gap-3 rounded-lg border p-3 text-sm hover:border-primary/50"
          :data-task-id="task.id"
        >
          <TaskDoneCheck class="z-10" :task="task" @toggle="toggleTaskDone" />
          <span class="font-mono text-xs text-muted-foreground">{{ task.key }}</span>
          <!-- Stretched over the row, so the whole row opens the task; the checkbox sits above it. -->
          <NuxtLink
            :to="{ path: `/tasks/${task.key}`, query: { ...projectQuery, from: epicTasksFrom } }"
            class="truncate after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
            :data-testid="`epic-task-${task.key}`"
            >{{ task.title }}</NuxtLink
          >
          <Badge variant="secondary" class="ml-auto shrink-0">{{ statusLabel(task.status) }}</Badge>
        </div>
      </section>
    </div>

    <Dialog :open="showDelete" @update:open="showDelete = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete epic</DialogTitle>
          <DialogDescription
            >Delete {{ epic?.key }} "{{ epic?.title }}"? Its tasks stay, without an epic.</DialogDescription
          >
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDelete = false">Cancel</Button>
          <Button variant="destructive" :disabled="busy" data-testid="epic-delete-confirm" @click="remove"
            >Delete</Button
          >
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <TaskWaitingDialog
      :open="waitingAsk.open"
      :count="waitingAsk.count"
      @update:open="onWaitingAskOpen"
      @confirm="onWaitingAskConfirm"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import taskActionsMixin from '~/lib/task-actions-mixin'
import taskWaitingAskMixin from '~/lib/task-waiting-ask-mixin'
import tasksPageMixin from '~/lib/tasks-page-mixin'
import { TASK_STATUS_LABELS } from '~/lib/tasks'

const SELECT_CLASS =
  'mt-1 flex h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const formOf = (epic) => ({
  title: epic.title,
  description: epic.description,
  status: epic.status,
  targetDate: epic.targetDate || '',
  areaId: epic.areaId || '',
  parentEpicId: epic.parentEpicId || '',
})

const EMPTY_FORM = { title: '', description: '', status: 'open', targetDate: '', areaId: '', parentEpicId: '' }

/** One epic of the active project: edit it and see its tasks. */
export default {
  name: 'TaskEpicPage',
  mixins: [tasksPageMixin, taskActionsMixin, taskWaitingAskMixin],
  data() {
    return {
      bootstrapOnProjectQuery: true,
      epic: null,
      form: { ...EMPTY_FORM },
      tasks: [],
      // The epic as the form last took it: edits are what differs from this, and only they are sent.
      synced: null,
      notFound: false,
      busy: false,
      refreshPending: false,
      showDelete: false,
      request: 0,
      selectClass: SELECT_CLASS,
    }
  },
  computed: {
    /** Back from a task of this epic: the project's tasks filtered to the epic. */
    epicTasksFrom() {
      const location = this.projectTasksLocation
      const query = new URLSearchParams({ ...location.query, epic: this.epic?.id || '' })
      return `${location.path}?${query}`
    },
    /** Top-level epics of the project this one can go inside (one level of nesting, Stage 12G). */
    parentChoices() {
      if (!this.epic) return []
      return this.epics.filter(
        (choice) =>
          choice.id !== this.epic.id &&
          !choice.parentEpicId &&
          (choice.status === 'open' || choice.id === this.epic.parentEpicId)
      )
    },
    /** The area the epic takes when it has none of its own: the chosen parent's. */
    parentAreaName() {
      const parent = this.epics.find((choice) => choice.id === this.form.parentEpicId)
      return parent?.areaId ? this.areas.find((area) => area.id === parent.areaId)?.name || '' : ''
    },
    routeKey() {
      return String(this.$route.params.key || '').toUpperCase()
    },
    dirty() {
      return Boolean(this.synced) && JSON.stringify(this.form) !== JSON.stringify(this.synced)
    },
  },
  created() {
    useHead({ title: this.routeKey || 'Epic' })
  },
  methods: {
    /** Another `?project=`: this epic (and any unsaved edit of it) belongs to the old project. */
    resetForProjectQuery() {
      this.request++
      this.epic = null
      this.form = { ...EMPTY_FORM }
      this.synced = null
      this.tasks = []
      this.notFound = false
      this.showDelete = false
      this.refreshPending = false
    },
    async loadTasksData() {
      await Promise.all([this.fetchEpic(), this.loadAreas(), this.loadEpics()])
    },
    /** Reads the epic and its tasks. A form with unsaved edits keeps them. */
    async fetchEpic() {
      const request = ++this.request
      const run = this.bootstrapRun
      try {
        const epicResponse = await $fetch(this.tasksApi(`/epics/${encodeURIComponent(this.routeKey)}`))
        const epic = epicResponse.data
        const taskResponse = await $fetch(this.tasksApi(), { query: { epic: epic.id } })
        if (request !== this.request || run !== this.bootstrapRun) return
        // A Done checkbox write started meanwhile: this answer may predate it; one refresh follows the write.
        if (this.taskWritesInFlight) {
          this.taskRefreshWanted = true
          return
        }
        if (!this.dirty) {
          this.form = formOf(epic)
          this.synced = formOf(epic)
        }
        this.epic = epic
        this.tasks = taskResponse.data || []
      } catch (err) {
        if (request !== this.request || run !== this.bootstrapRun) return
        if (apiErrorStatus(err) === 404) this.notFound = true
        else throw err
      }
    },
    async onTasksRealtimeChange() {
      if (!this.ready) return
      if (this.taskWritesInFlight) {
        this.taskRefreshWanted = true
        return
      }
      if (this.busy) {
        this.refreshPending = true
        return
      }
      try {
        await Promise.all([this.fetchEpic(), this.loadEpics(), this.loadAreas()])
      } catch {
        // Keep what is shown; the next change tries again.
      }
    },
    statusLabel(status) {
      return TASK_STATUS_LABELS[status] || status
    },
    // Quick actions (lib/task-actions-mixin.ts): the Done checkbox; the refetch also updates the progress counts.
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
      this.tasks = [...this.tasks, ...restored.filter((task) => !this.tasks.some((item) => item.id === task.id))]
    },
    taskActionsRefresh() {
      this.onTasksRealtimeChange()
    },
    taskActionsBegin() {
      this.taskWritesInFlight++
      this.taskRefreshWanted = true
      // A read started before the write would show the old state: dropped; the refresh at the end replaces it.
      this.request++
    },
    taskActionsActive() {
      return this.ready && !this.showDelete
    },
    /** Sends only the fields edited here, so a change someone else made meanwhile is not undone. */
    async save() {
      const sent = {}
      for (const key of Object.keys(this.form)) {
        if (this.form[key] !== this.synced[key]) sent[key] = this.form[key]
      }
      const body = { ...sent }
      if ('title' in body) body.title = body.title.trim()
      if ('targetDate' in body) body.targetDate = body.targetDate || null
      if ('areaId' in body) body.areaId = body.areaId || null
      if ('parentEpicId' in body) body.parentEpicId = body.parentEpicId || null
      this.busy = true
      // A save that ends after the page moved to another project changes nothing shown there.
      const run = this.bootstrapRun
      try {
        const response = await $fetch(this.tasksApi(`/epics/${this.epic.id}`), { method: 'PATCH', body })
        if (run !== this.bootstrapRun) return
        this.request++
        const saved = formOf(response.data)
        // Fields typed while the save ran keep the new text.
        for (const key of Object.keys(this.form)) {
          if (this.form[key] === (key in sent ? sent[key] : this.synced[key])) this.form[key] = saved[key]
        }
        this.synced = saved
        this.epic = response.data
        // Parent choices and the parent's area follow the change (one level of nesting).
        this.loadEpics()
        toast.success('Epic saved')
      } catch (err) {
        if (run === this.bootstrapRun) toast.error(apiErrorMessage(err, 'Could not save the epic'))
      } finally {
        this.finishBusy()
      }
    },
    /** Ends a save or delete and runs a realtime refresh that arrived meanwhile. */
    finishBusy() {
      this.busy = false
      if (this.refreshPending) {
        this.refreshPending = false
        this.onTasksRealtimeChange()
      }
    },
    async remove() {
      this.busy = true
      const run = this.bootstrapRun
      try {
        await $fetch(this.tasksApi(`/epics/${this.epic.id}`), { method: 'DELETE' })
        if (run !== this.bootstrapRun) return
        this.showDelete = false
        await navigateTo({ path: '/tasks/epics', query: this.projectQuery })
      } catch (err) {
        if (run === this.bootstrapRun) toast.error(apiErrorMessage(err, 'Could not delete the epic'))
      } finally {
        this.finishBusy()
      }
    },
    /** Another project was picked: this epic belongs to the old one. */
    async onTasksProjectChanged() {
      if (this.ignoreProjectEvent) return
      // The project the user just picked: its epics, not the old project's.
      await navigateTo('/tasks/epics')
    },
  },
}
</script>
