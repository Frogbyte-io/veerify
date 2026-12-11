<template>
  <Sheet :open="open" @update:open="(value) => !value && $emit('close')">
    <SheetContent
      side="right"
      class="flex h-full w-full flex-col gap-0 p-0 sm:max-w-xl [&>button.absolute]:hidden"
      :style="keyboardStyle"
      data-testid="task-detail-panel"
    >
      <header class="flex items-center gap-2 border-b px-3 py-2">
        <Button variant="ghost" size="icon" aria-label="Close" data-testid="task-detail-close" @click="$emit('close')">
          <Icon name="lucide:arrow-left" class="h-4 w-4 sm:hidden" />
          <Icon name="lucide:x" class="hidden h-4 w-4 sm:block" />
        </Button>
        <span class="font-mono text-xs text-muted-foreground" data-testid="task-detail-key">{{
          task?.key || taskKey
        }}</span>
        <span v-if="projectName" class="truncate text-xs text-muted-foreground">· {{ projectName }}</span>
        <div class="ml-auto flex items-center gap-1">
          <Button
            v-if="task"
            size="sm"
            :variant="isDone ? 'outline' : 'default'"
            :disabled="saving || loading"
            data-testid="task-detail-done"
            @click="toggleDone"
          >
            <Icon :name="isDone ? 'lucide:rotate-ccw' : 'lucide:check'" class="mr-1.5 h-4 w-4" />
            {{ isDone ? 'Reopen' : 'Mark done' }}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon" aria-label="More" data-testid="task-detail-menu">
                <Icon name="lucide:ellipsis-vertical" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem v-if="fullPage" as-child>
                <NuxtLink :to="fullPage" data-testid="task-detail-full">
                  <Icon name="lucide:maximize-2" class="mr-2 h-4 w-4" />Open full page
                </NuxtLink>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="githubUrl" as-child>
                <a :href="githubUrl" target="_blank" rel="noopener" data-testid="task-detail-github">
                  <Icon name="lucide:github" class="mr-2 h-4 w-4" />Open on GitHub
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem
                v-if="canCreateIssue"
                data-testid="task-detail-github-create"
                @select="openGithubCreate"
              >
                <Icon name="lucide:github" class="mr-2 h-4 w-4" />Create GitHub issue…
              </DropdownMenuItem>
              <DropdownMenuItem
                v-if="task && !loading"
                data-testid="task-detail-move"
                @select="$emit('move', moveTask)"
              >
                <Icon name="lucide:arrow-right-left" class="mr-2 h-4 w-4" />Move…
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="task-detail-copy" @select="copyLink">
                <Icon name="lucide:link" class="mr-2 h-4 w-4" />Copy link
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="loading" class="space-y-3 p-4" data-testid="task-detail-loading">
          <Skeleton class="h-7 w-3/4" />
          <Skeleton class="h-4 w-1/2" />
          <Skeleton class="h-24 w-full" />
        </div>
        <div v-else-if="error" class="space-y-3 p-4 text-sm" data-testid="task-detail-error">
          <p class="text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load">Retry</Button>
        </div>
        <div v-else-if="task" class="space-y-5 p-4">
          <SheetHeader class="space-y-2 p-0 text-left">
            <SheetTitle class="flex items-start gap-2 text-lg leading-snug" data-testid="task-detail-title">
              <TaskStatusIcon :status="task.status" :size="18" class="mt-1 shrink-0" />
              <span>{{ task.title }}</span>
            </SheetTitle>
            <SheetDescription class="sr-only">Task details</SheetDescription>
          </SheetHeader>

          <TaskDetailFields
            :task="task"
            :personal="isPersonal"
            :members="members"
            :labels="labels"
            :epics="epics"
            :api="spaceApi"
            :disabled="loading"
            :busy="busyFields"
            @save="saveFields"
            @label-created="onLabelCreated"
          />

          <section class="space-y-1">
            <h2 class="text-sm font-semibold">Description</h2>
            <TaskMentionText
              v-if="task.description"
              :text="task.description"
              :members="members"
              class="text-sm"
              data-testid="task-detail-description"
            />
            <p v-else class="text-sm text-muted-foreground">No description.</p>
          </section>

          <TaskComments
            :key="task.id"
            :api="taskApi"
            :members="isPersonal ? [] : members"
            :personal-owner-id="isPersonal ? task.ownerUserId || '' : ''"
            :github-issue="githubRef"
            :github-one-way="Boolean(task.github && task.github.oneWay)"
            composer-to="#task-detail-composer"
          />
        </div>
      </div>
      <TaskGithubCreate
        v-if="task && !loading && !isPersonal && !task.github && space"
        ref="githubCreate"
        :key="taskApi"
        :project-id="space"
        :api="taskApi"
        :trigger="false"
        @available="githubCreateAvailable = $event"
        @created="onIssueCreated"
      />
      <!-- The comment composer, pinned below the scrolling task (TaskComments renders its form here). -->
      <footer
        v-if="task && !loading && !error"
        id="task-detail-composer"
        class="shrink-0 border-t bg-background px-4 py-3"
        data-testid="task-detail-composer"
      />
    </SheetContent>
  </Sheet>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import {
  isUnknownSaveOutcome,
  noteServerClock,
  queueTaskSave,
  taskSaveFetchOptions,
  taskSaveQueue,
} from '~/lib/task-save-queue'
import { watchVisualViewport } from '~/lib/task-page-screen'
import { PERSONAL_SPACE } from '~/lib/tasks'

/** The chip a PATCH body belongs to. */
const PATCH_FIELDS = {
  status: 'status',
  priority: 'priority',
  dueDate: 'due',
  epicId: 'epic',
  addAssigneeIds: 'assignees',
  removeAssigneeIds: 'assignees',
  addLabelIds: 'labels',
  removeLabelIds: 'labels',
}

function fieldsOf(patch) {
  return [...new Set(Object.keys(patch).map((key) => PATCH_FIELDS[key] || key))]
}

/**
 * A task opened from the Tasks page (Stage 11C): a panel on the right on desktop, full screen on a phone. Shows the
 * task with Mark done / Reopen, its fields as editable chips (`TaskDetailFields`) and its comments, with the comment
 * composer pinned to the bottom (above the on-screen keyboard on phones) (an Internal comment stays in Veerify, never on GitHub). The ⋯ menu
 * opens the full page and the linked GitHub issue, or creates one (`TaskGithubCreate`). `taskKey` names it (`?task=` in the URL); `hint` is the row it
 * was opened from, when the list has it (its project tells where to read it).
 */
export default {
  name: 'TaskDetailPanel',
  props: {
    open: { type: Boolean, default: false },
    taskKey: { type: String, default: '' },
    hint: { type: Object, default: null },
    /** The task's space from the URL (`?taskProject=`, a project id or `personal`): a key is looked up only there. */
    taskProject: { type: String, default: '' },
    projects: { type: Array, default: () => [] },
  },
  emits: ['close', 'changed', 'move'],
  data() {
    return {
      task: null,
      space: '',
      members: [],
      loading: false,
      error: '',
      saving: false,
      request: 0,
      labels: [],
      epics: [],
      /** Fields with a save in flight (`status`, `assignees`, ...): each is disabled until its save settles. */
      busyFields: {},
      /** The project has a repository a new issue can go to (reported by `TaskGithubCreate`). */
      githubCreateAvailable: false,
      /** The visible viewport on phones (the on-screen keyboard shrinks it), so the composer stays above it. */
      viewport: null,
    }
  },
  computed: {
    isPersonal() {
      return this.space === PERSONAL_SPACE
    },
    isDone() {
      return this.task?.status === 'done'
    },
    /** The task as the Move dialog needs it (its project from where it was read). */
    moveTask() {
      if (!this.task) return null
      return {
        id: this.task.id,
        key: this.task.key,
        projectId: this.isPersonal ? null : this.space,
        inboxConversationId: this.task.inboxConversationId || null,
      }
    },
    spaceApi() {
      return this.space ? `/api/tasks/projects/${encodeURIComponent(this.space)}` : ''
    },
    keyboardStyle() {
      // Only while the keyboard (or browser chrome) leaves less than the full window.
      if (!this.viewport || this.viewport.inset < 1) return undefined
      return { top: `${this.viewport.offsetTop}px`, height: `${this.viewport.height}px` }
    },
    taskApi() {
      return this.task ? `/api/tasks/projects/${encodeURIComponent(this.space)}/${this.task.id}` : ''
    },
    projectName() {
      if (!this.space) return ''
      if (this.isPersonal) return 'Personal'
      return this.projects.find((project) => project.id === this.space)?.name || ''
    },
    /** The task's own page; its Back returns to this list as it is (without the panel). */
    fullPage() {
      if (!this.task) return null
      const list = { ...this.$route.query }
      delete list.task
      delete list.taskProject
      const from = this.$router.resolve({ path: this.$route.path, query: list }).fullPath
      return {
        path: `/tasks/${this.task.key}`,
        query: this.isPersonal ? { from } : { project: this.space, from },
      }
    },
    githubUrl() {
      return this.task?.github?.url || ''
    },
    /** ⋯ → Create GitHub issue: a project task without an issue, in a project with a repository that takes one. */
    canCreateIssue() {
      return Boolean(this.task && !this.loading && !this.isPersonal && !this.task.github && this.githubCreateAvailable)
    },
    githubRef() {
      const github = this.task?.github
      return github?.number ? `${github.repoFullName}#${github.number}` : ''
    },
  },
  watch: {
    taskKey: {
      handler() {
        if (this.open) this.load()
      },
    },
    taskProject() {
      if (this.open) this.load()
    },
    open: {
      handler(value) {
        if (value) this.load()
        else this.request++
      },
      immediate: true,
    },
  },
  mounted() {
    this.stopViewport = watchVisualViewport((viewport) => (this.viewport = viewport))
  },
  beforeUnmount() {
    this.stopViewport?.()
    // An answer still on its way never acts (or rewrites the URL) after the panel is gone.
    this.request++
  },
  methods: {
    /** Reads the task (its space from the row it was opened from, else from its key) and who can be mentioned. */
    async load() {
      const key = this.taskKey
      const wanted = this.taskProject
      if (!key) return
      const request = ++this.request
      const current = () => request === this.request && this.open && this.taskKey === key && this.taskProject === wanted
      // Another task (another key, or the same key in another space): nothing of the previous one stays shown or
      // actionable while this one loads.
      if (this.task && (this.task.key !== key || (wanted && this.space !== wanted))) {
        this.task = null
        this.space = ''
      }
      this.loading = true
      this.error = ''
      try {
        // The row is used only when it is the same task in the same space as the link names (keys repeat across
        // workspaces).
        const hintSpace = this.hint && this.hint.key === key ? this.hint.projectId || PERSONAL_SPACE : ''
        const hintFits = hintSpace && (!wanted || hintSpace === wanted)
        let space = hintFits ? hintSpace : wanted
        let id = hintFits ? this.hint.id : ''
        if (!space) {
          const resolved = await $fetch(`/api/tasks/resolve/${encodeURIComponent(key)}`)
          if (!current()) return
          space = resolved.data.projectId
          id = resolved.data.id || resolved.data.taskId
        }
        const base = `/api/tasks/projects/${encodeURIComponent(space)}`
        // A save still queued from the task page reaches the server first.
        await taskSaveQueue.current
        if (!current()) return
        const project = space !== PERSONAL_SPACE
        // People, labels and epics feed the editable fields; the task shows without them.
        const optional = (path) => (project ? $fetch(`${base}/${path}`).catch(() => null) : Promise.resolve(null))
        const [response, people, labels, epics] = await Promise.all([
          this.readTask(base, id || key, key, space),
          optional('assignees'),
          optional('labels'),
          optional('epics'),
        ])
        if (!current()) return
        this.space = response.space || space
        this.task = response.data
        if (response.moved) {
          // The link named where the task was: the URL now names where it is (this reloads the panel's lists there).
          this.$router.replace({
            query: { ...this.$route.query, task: response.data.key, taskProject: response.space },
          })
        }
        this.members = people?.data || []
        this.labels = labels?.data || []
        this.epics = (epics?.data || []).filter((epic) => epic.status !== 'closed' || epic.id === response.data.epicId)
      } catch (err) {
        if (current()) {
          // Nothing of another task stays actionable behind the error.
          this.task = null
          this.space = ''
          this.error = apiErrorMessage(err, 'Could not open the task')
        }
      } finally {
        if (current()) this.loading = false
      }
    },
    /**
     * Reads the task in `space`. A link that names the space of a task that has moved since (404 there) follows the
     * move through the resolver, which only answers for someone who can open the task where it is now; the URL then
     * names its current key and space.
     */
    async readTask(base, ref, key, space) {
      try {
        return await $fetch(`${base}/${encodeURIComponent(ref)}`, { onResponse: noteServerClock })
      } catch (err) {
        // Gone from that space (404), or the space is closed to the caller now (403, e.g. Tasks switched off there
        // after the move): the resolver finds where the task is now, only if the caller can open it there.
        const status = apiErrorStatus(err)
        if (status !== 404 && status !== 403) throw err
        const resolved = await $fetch(`/api/tasks/resolve/${encodeURIComponent(key)}`, {
          // A personal key is looked up among the caller's own tasks (and the keys they left behind).
          query: space === PERSONAL_SPACE ? {} : { project: space },
        }).catch(() => {
          throw err
        })
        const moved = resolved.data
        if (moved.projectId === space && (moved.key || key) === key) throw err
        const response = await $fetch(
          `/api/tasks/projects/${encodeURIComponent(moved.projectId)}/${encodeURIComponent(moved.taskId || moved.id)}`
        )
        // Returned, not applied here: `load` names the new place in the URL only if it is still the current request.
        return { ...response, space: moved.projectId, moved: true }
      }
    },
    async toggleDone() {
      if (!this.task || this.saving || this.loading) return
      const task = this.task
      const status = task.status === 'done' ? 'todo' : 'done'
      this.saving = true
      const url = this.taskApi
      // In the shared save queue, so a later save from the task page lands after this one.
      try {
        const response = await queueTaskSave((signal, job) =>
          $fetch(url, { method: 'PATCH', body: { status }, signal, ...taskSaveFetchOptions(job) })
        )
        if (this.task?.id === task.id) this.task = response.data
        this.$emit('changed', response.data)
        if (status === 'done') toast.success(`${task.key} is done`)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the task'))
        // It may have been applied after all: show what the server has.
        if (isUnknownSaveOutcome(err) && this.task?.id === task.id) this.load()
      } finally {
        this.saving = false
      }
    },
    /**
     * Saves a field change from the editable chips: queued with the task page's saves (one PATCH at a time, with a
     * deadline), the answer shown when it is still the same task. Assignees and labels go as deltas.
     */
    async saveFields(patch) {
      if (!this.task || this.loading) return
      const task = this.task
      const url = this.taskApi
      const fields = fieldsOf(patch)
      // One save per field at a time: a second pick while the first is in flight could be skipped or doubled.
      if (fields.some((field) => this.busyFields[field])) return
      this.busyFields = { ...this.busyFields, ...Object.fromEntries(fields.map((field) => [field, true])) }
      try {
        const response = await queueTaskSave((signal, job) =>
          $fetch(url, { method: 'PATCH', body: patch, signal, ...taskSaveFetchOptions(job) })
        )
        if (this.task?.id === task.id && this.taskApi === url) this.task = response.data
        this.$emit('changed', response.data)
      } catch (err) {
        if (this.task?.id === task.id) {
          toast.error(apiErrorMessage(err, 'Could not save the task'))
          if (isUnknownSaveOutcome(err)) this.load()
        }
      } finally {
        this.busyFields = Object.fromEntries(
          Object.entries(this.busyFields).filter(([field]) => !fields.includes(field))
        )
      }
    },
    openGithubCreate() {
      // After the menu has closed and given focus back, so the dialog keeps it.
      setTimeout(() => this.$refs.githubCreate?.openDialog(), 0)
    },
    async onIssueCreated() {
      // The task now shows its pending issue (and "Open on GitHub" once it exists); the list hears about it too.
      // Read quietly, not through load(): the panel stays up, so an unsent comment is kept.
      const api = this.taskApi
      const id = this.task?.id
      try {
        // A field save still queued reaches the server first, so this read never brings back an older value.
        await taskSaveQueue.current
        const response = await $fetch(api, { onResponse: noteServerClock })
        if (this.task?.id !== id || this.taskApi !== api || !response?.data) return
        this.task = response.data
        this.$emit('changed', this.task)
      } catch (err) {
        // The issue is being created either way; say so, since the panel cannot show it yet (only for this task).
        if (this.task?.id !== id || this.taskApi !== api) return
        toast.error(apiErrorMessage(err, 'The issue is being created, but the task could not be refreshed'))
      }
    },
    onLabelCreated(label) {
      if (label && !this.labels.some((item) => item.id === label.id)) this.labels = [...this.labels, label]
    },
    async copyLink() {
      try {
        // The loaded task's own key and space: a key alone can name another task in another workspace.
        const query = { ...this.$route.query }
        if (this.task) {
          query.task = this.task.key
          query.taskProject = this.space || PERSONAL_SPACE
        }
        const href = this.$router.resolve({ path: this.$route.path, query }).href
        await navigator.clipboard.writeText(new URL(href, window.location.origin).toString())
        toast.success('Link copied')
      } catch {
        toast.error('Could not copy the link')
      }
    },
  },
}
</script>
