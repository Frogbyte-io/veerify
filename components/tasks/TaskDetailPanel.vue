<template>
  <Sheet :open="open" @update:open="(value) => !value && $emit('close')">
    <SheetContent
      side="right"
      class="flex h-full w-full flex-col gap-0 p-0 sm:max-w-xl [&>button.absolute]:hidden"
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
            :disabled="saving"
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

          <dl class="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt class="text-muted-foreground">Status</dt>
            <dd data-testid="task-detail-status">{{ statusLabel }}</dd>
            <dt class="text-muted-foreground">Assignees</dt>
            <dd>
              <span v-if="!task.assignees?.length" class="text-muted-foreground">Nobody</span>
              <span v-else class="flex flex-wrap items-center gap-2">
                <TaskAssignees :assignees="task.assignees" />
                <span class="truncate">{{ task.assignees.map((person) => person.name).join(', ') }}</span>
              </span>
            </dd>
            <dt class="text-muted-foreground">Priority</dt>
            <dd>{{ priorityLabel }}</dd>
            <template v-if="task.dueDate">
              <dt class="text-muted-foreground">Due</dt>
              <dd><TaskDueDate :date="task.dueDate" :status="task.status" /></dd>
            </template>
            <template v-if="task.labels?.length">
              <dt class="text-muted-foreground">Labels</dt>
              <dd class="flex flex-wrap gap-1">
                <TaskLabelChip v-for="label in task.labels" :key="label.id" :label="label" />
              </dd>
            </template>
            <template v-if="task.github">
              <dt class="text-muted-foreground">GitHub</dt>
              <dd><TaskGithubBadges :github="task.github" /></dd>
            </template>
          </dl>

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
          />
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { isUnknownSaveOutcome, queueTaskSave, taskSaveQueue, TASK_SAVE_HEADERS } from '~/lib/task-save-queue'
import { PERSONAL_SPACE, TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '~/lib/tasks'

/**
 * A task opened from the Tasks page (Stage 11C): a panel on the right on desktop, full screen on a phone. Shows the
 * task with Mark done / Reopen and its comments (an Internal comment stays in Veerify, never on GitHub). The ⋯ menu
 * opens the full page and the linked GitHub issue. `taskKey` names it (`?task=` in the URL); `hint` is the row it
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
  emits: ['close', 'changed'],
  data() {
    return {
      task: null,
      space: '',
      members: [],
      loading: false,
      error: '',
      saving: false,
      request: 0,
    }
  },
  computed: {
    isPersonal() {
      return this.space === PERSONAL_SPACE
    },
    isDone() {
      return this.task?.status === 'done'
    },
    taskApi() {
      return this.task ? `/api/tasks/projects/${encodeURIComponent(this.space)}/${this.task.id}` : ''
    },
    statusLabel() {
      return TASK_STATUS_LABELS[this.task?.status] || this.task?.status || ''
    },
    priorityLabel() {
      return TASK_PRIORITY_LABELS[this.task?.priority] || 'None'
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
  methods: {
    /** Reads the task (its space from the row it was opened from, else from its key) and who can be mentioned. */
    async load() {
      const key = this.taskKey
      const wanted = this.taskProject
      if (!key) return
      const request = ++this.request
      const current = () => request === this.request && this.open && this.taskKey === key && this.taskProject === wanted
      // Another task: nothing of the previous one stays shown or actionable while this one loads.
      if (this.task && this.task.key !== key) {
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
        const [response, people] = await Promise.all([
          $fetch(`${base}/${encodeURIComponent(id || key)}`),
          space === PERSONAL_SPACE ? Promise.resolve(null) : $fetch(`${base}/assignees`).catch(() => null),
        ])
        if (!current()) return
        this.space = space
        this.task = response.data
        this.members = people?.data || []
      } catch (err) {
        if (current()) this.error = apiErrorMessage(err, 'Could not open the task')
      } finally {
        if (current()) this.loading = false
      }
    },
    async toggleDone() {
      if (!this.task || this.saving) return
      const task = this.task
      const status = task.status === 'done' ? 'todo' : 'done'
      this.saving = true
      const url = this.taskApi
      // In the shared save queue, so a later save from the task page lands after this one.
      try {
        const response = await queueTaskSave((signal) =>
          $fetch(url, { method: 'PATCH', body: { status }, signal, headers: TASK_SAVE_HEADERS })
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
    async copyLink() {
      try {
        await navigator.clipboard.writeText(window.location.href)
        toast.success('Link copied')
      } catch {
        toast.error('Could not copy the link')
      }
    },
  },
}
</script>
