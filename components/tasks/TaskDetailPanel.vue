<template>
  <TaskPanelFrame
    :docked="docked"
    :open="open"
    :title="task ? `${task.key} ${task.title}` : taskKey || 'Task'"
    :sheet-style="keyboardStyle"
    @close="$emit('close')"
  >
    <!-- Docked with nothing selected (#230): how to pick a task. -->
    <div
      v-if="docked && !taskKey"
      class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
      data-testid="task-detail-empty"
    >
      <Icon name="lucide:mouse-pointer-click" class="h-7 w-7 text-muted-foreground/70" />
      <p class="font-medium text-foreground">No task selected</p>
      <p class="max-w-60">Click a task to see and edit it here. Double-click it to open it large.</p>
      <p class="flex flex-wrap items-center justify-center gap-1.5 text-xs">
        <Kbd>↑</Kbd><Kbd>↓</Kbd><span>move</span><Kbd>Enter</Kbd><span>open</span>
      </p>
    </div>

    <template v-else>
      <header class="flex items-center gap-1.5 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="icon"
          class="shrink-0"
          :aria-label="docked ? 'Clear the selection' : 'Close'"
          data-testid="task-detail-close"
          @click="$emit('close')"
        >
          <!-- Wrapped: the icon's own display style wins over `hidden` on the icon itself (both showed on phones). -->
          <span class="flex sm:hidden"><Icon name="lucide:arrow-left" class="h-4 w-4" /></span>
          <span class="hidden sm:flex"><Icon name="lucide:x" class="h-4 w-4" /></span>
        </Button>
        <span class="shrink-0 font-mono text-xs text-muted-foreground" data-testid="task-detail-key">{{
          task?.key || taskKey
        }}</span>
        <span v-if="projectName && !compact" class="min-w-0 truncate text-xs text-muted-foreground"
          >· {{ projectName }}</span
        >
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <template v-if="task && !compact">
            <!-- Pull requests connected on GitHub (#230 Stage C). -->
            <TaskPullRequestButton v-if="task.pullRequests?.length" :pull-requests="task.pullRequests" />
            <!-- The linked GitHub issue, or Create issue on a project with a connected repository (#230). -->
            <Button
              v-if="githubUrl"
              as-child
              variant="outline"
              size="sm"
              class="h-7 px-2 text-xs"
              :title="`${githubRef} on GitHub`"
            >
              <a :href="githubUrl" target="_blank" rel="noopener noreferrer" data-testid="task-detail-github-issue">
                <Icon name="lucide:github" class="mr-1 h-3.5 w-3.5" />#{{ task.github.number }}
              </a>
            </Button>
            <Button
              v-else-if="task.github && task.github.state === 'pending_create'"
              variant="outline"
              size="sm"
              class="h-7 px-2 text-xs"
              disabled
              data-testid="task-detail-github-pending"
            >
              <Icon name="lucide:loader-2" class="mr-1 h-3.5 w-3.5 animate-spin" />Issue
            </Button>
            <Button
              v-else-if="canCreateIssue"
              variant="outline"
              size="sm"
              class="h-7 px-2 text-xs"
              title="Create a GitHub issue"
              data-testid="task-detail-github-create-open"
              @click="openGithubCreate"
            >
              <Icon name="lucide:github" class="mr-1 h-3.5 w-3.5" />Create issue
            </Button>
            <Button
              size="sm"
              class="h-7 px-2 text-xs"
              :variant="isDone ? 'outline' : 'default'"
              :disabled="saving || loading"
              data-testid="task-detail-done"
              @click="toggleDone"
            >
              <Icon :name="isDone ? 'lucide:rotate-ccw' : 'lucide:check'" class="mr-1 h-3.5 w-3.5" />
              {{ isDone ? 'Reopen' : 'Mark done' }}
            </Button>
          </template>
          <Button
            v-if="task"
            variant="ghost"
            size="icon"
            class="h-7 w-7"
            aria-label="Open large"
            title="Open large (double-click or Enter)"
            data-testid="task-detail-open-large"
            @click="openFull"
          >
            <Icon name="lucide:maximize-2" class="h-4 w-4" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon" class="h-7 w-7" aria-label="More" data-testid="task-detail-menu">
                <Icon name="lucide:ellipsis-vertical" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-52">
              <DropdownMenuItem
                v-if="docked && task && !compact"
                data-testid="task-detail-choose-fields"
                @select="customize = true"
              >
                <Icon name="lucide:sliders-horizontal" class="mr-2 h-4 w-4" />Choose fields…
              </DropdownMenuItem>
              <DropdownMenuItem v-if="fullPage" as-child>
                <NuxtLink :to="fullPage" data-testid="task-detail-full">
                  <Icon name="lucide:external-link" class="mr-2 h-4 w-4" />Open full page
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
              <DropdownMenuItem
                v-if="task && !loading"
                data-testid="task-detail-copy-agent-prompt"
                @select="copyAgentPrompt"
              >
                <Icon name="lucide:bot" class="mr-2 h-4 w-4" />Copy agent prompt
              </DropdownMenuItem>
              <DropdownMenuItem v-if="task && !loading" data-testid="task-detail-save-library" @select="saveToLibrary">
                <Icon name="lucide:library" class="mr-2 h-4 w-4" />Save to library
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="loading && !task" class="space-y-3 p-4" data-testid="task-detail-loading">
          <Skeleton class="h-7 w-3/4" />
          <Skeleton class="h-4 w-1/2" />
          <Skeleton class="h-24 w-full" />
        </div>
        <div v-else-if="error" class="space-y-3 p-4 text-sm" data-testid="task-detail-error">
          <p class="text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load">Retry</Button>
        </div>

        <!-- Compact (a narrow pane): the essentials, Done and Open. -->
        <div v-else-if="task && compact" class="space-y-3 p-3" data-testid="task-detail-compact">
          <h2 class="flex items-start gap-2 text-sm font-semibold leading-snug" data-testid="task-detail-title">
            <TaskStatusIcon :status="task.status" :size="16" class="mt-0.5 shrink-0" />
            <span>{{ task.title }}</span>
          </h2>
          <TaskDetailFields
            :task="task"
            :personal="isPersonal"
            :members="members"
            :labels="labels"
            :epics="epics"
            :areas="areas"
            :api="spaceApi"
            :disabled="loading"
            :busy="busyFields"
            :only="compactParts"
            :off="off"
            @save="saveFields"
            @label-created="onLabelCreated"
          />
          <div class="flex gap-1.5">
            <Button
              size="sm"
              class="flex-1"
              :variant="isDone ? 'outline' : 'default'"
              :disabled="saving || loading"
              data-testid="task-detail-done"
              @click="toggleDone"
            >
              {{ isDone ? 'Reopen' : 'Done' }}
            </Button>
            <Button size="sm" variant="outline" class="flex-1" data-testid="task-detail-compact-open" @click="openFull">
              Open
            </Button>
          </div>
          <p class="text-xs text-muted-foreground">
            Widen the pane, or open the task, for the description and comments.
          </p>
        </div>

        <div v-else-if="task" class="space-y-4 p-4">
          <!-- Choose fields… (#230): a switch per chip and section, saved in this browser; the pane updates live. -->
          <div
            v-if="customize"
            class="space-y-3 rounded-md border border-primary/30 bg-primary-soft px-3 py-2.5 text-sm"
            data-testid="task-detail-customize"
          >
            <div class="flex items-center gap-3">
              <span class="flex-1">Choose what the pane shows. Saved in this browser, for every task.</span>
              <Button size="sm" data-testid="task-detail-customize-done" @click="customize = false">Done</Button>
            </div>
            <ul class="grid grid-cols-2 gap-x-4 gap-y-2">
              <li v-for="part in paneParts" :key="part.key">
                <label class="flex cursor-pointer items-center gap-2">
                  <TaskPanePartSwitch
                    :part="part.key"
                    :label="part.label"
                    :on="!off.includes(part.key)"
                    @toggle="$emit('toggle-part', $event)"
                  />{{ part.label }}
                </label>
              </li>
            </ul>
            <p class="text-xs text-muted-foreground">
              Start date, GitHub details, the Agent section and activity are in the full view.
            </p>
          </div>

          <div class="space-y-2.5">
            <h2 class="flex items-start gap-2 text-lg font-semibold leading-snug" data-testid="task-detail-title">
              <TaskStatusIcon :status="task.status" :size="18" class="mt-1 shrink-0" />
              <span>{{ task.title }}</span>
            </h2>
            <!-- Stage 12L: status, assignees, due and priority as chips; epic · labels as one muted line. -->
            <TaskDetailFields
              :task="task"
              :personal="isPersonal"
              :members="members"
              :labels="labels"
              :epics="epics"
              :areas="areas"
              :api="spaceApi"
              :disabled="loading"
              :busy="busyFields"
              :off="off"
              @save="saveFields"
              @label-created="onLabelCreated"
            />
          </div>

          <!-- The description, clamped (Show more), so it is never below the fold. -->
          <section v-if="shows('description')" class="space-y-1" data-testid="task-detail-description-section">
            <!-- Stage 12K: a long description's AI summary first; the description then takes fewer lines. -->
            <TaskDescriptionSummary v-if="task.summary && task.description" :summary="task.summary" />
            <TaskDescriptionClamp
              v-if="task.description"
              :lines="task.summary ? 3 : 6"
              :reset-key="task.id"
              testid="task-detail-description-clamp"
            >
              <TaskMentionText
                :text="task.description"
                :members="members"
                class="text-sm"
                data-testid="task-detail-description"
              />
            </TaskDescriptionClamp>
            <p v-else class="text-sm text-muted-foreground" data-testid="task-detail-no-description">No description.</p>
          </section>

          <!-- Stage 12A: what it needs and unlocks, as compact chip rows. -->
          <dl
            v-if="shows('dependencies')"
            class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-sm"
            data-testid="task-detail-dependencies"
          >
            <TaskDependencies
              layout="grid"
              :task="task"
              :api="taskApi"
              :personal="isPersonal"
              :disabled="loading"
              @changed="onDependenciesChanged"
              @open="openDependency"
            />
          </dl>

          <!-- Stage 12A: what a Waiting task waits on. -->
          <TaskWaitingBox
            v-if="task.status === 'waiting'"
            :task="task"
            :disabled="loading || busyFields.status"
            @save="saveFields"
          />

          <!-- Stage 12B: the checklist, after Needs / Unlocks. -->
          <TaskChecklist
            v-if="shows('checklist')"
            :api="taskApi"
            :github-linked="Boolean(task.github)"
            :remote-summary="task.checklist"
            @changed="onChecklistChanged"
          />

          <TaskComments
            v-if="shows('comments')"
            :key="task.id"
            :api="taskApi"
            :members="isPersonal ? [] : members"
            :personal-owner-id="isPersonal ? task.ownerUserId || '' : ''"
            :github-issue="githubRef"
            :github-one-way="Boolean(task.github && task.github.oneWay)"
            :composer-to="composerTarget"
            :composer="commentComposer"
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
      <!--
        ⋯ → Copy agent prompt (Stage 12C): the Agent section (preview, Edit, Start) is in the full view only (#287);
        the panel copies through this headless one, which reads the prompt only on Copy.
      -->
      <TaskAgentSection
        v-if="task && !loading"
        ref="agentCopy"
        :key="`copy:${taskApi}`"
        :api="taskApi"
        :task-key="task.key"
        :version="task.updatedAt"
        headless
      />
      <!-- The comment composer, pinned below the scrolling task (TaskComments renders its form here). -->
      <footer
        v-if="task && !error && !compact && shows('comments')"
        :id="composerId"
        class="shrink-0 border-t bg-background px-4 py-3"
        data-testid="task-detail-composer"
      />
    </template>
  </TaskPanelFrame>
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
import { PANE_COMPACT_PARTS, panePartsFor } from '~/lib/task-pane'
import { completionMessage } from '~/lib/task-dependencies'
import { PERSONAL_SPACE } from '~/lib/tasks'

let panelCount = 0

/** The chip a PATCH body belongs to. */
const PATCH_FIELDS = {
  status: 'status',
  priority: 'priority',
  dueDate: 'due',
  epicId: 'epic',
  areaId: 'area',
  addAssigneeIds: 'assignees',
  removeAssigneeIds: 'assignees',
  addLabelIds: 'labels',
  removeLabelIds: 'labels',
  waitingReason: 'status',
  waitingUntil: 'status',
}

function fieldsOf(patch) {
  return [...new Set(Object.keys(patch).map((key) => PATCH_FIELDS[key] || key))]
}

/**
 * A task opened from the Tasks page (Stage 11C): docked next to the list from 1024px (#230, `docked`), else a sheet on
 * the right (full screen on a phone). Shows the task with Mark done / Reopen, its GitHub issue (or Create issue, also in
 * ⋯; one `TaskGithubCreate` dialog), its properties as chips under the title with an epic · labels line (`TaskDetailFields`,
 * Stage 12L), the description, Needs / Unlocks and its comments, with the comment composer pinned to the bottom (above
 * the on-screen keyboard on phones) (an Internal comment stays in Veerify, never on GitHub). Choose fields… switches
 * parts off (`off`, kept by the page); `compact` shows only the essentials. ⤢ asks the page to open the task large.
 * `taskKey` names it (`?task=` in the URL); `hint` is the row it was opened from, when the list has it (its project
 * tells where to read it).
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
    /** Docked next to the list on the Tasks page (#230) instead of a sheet: always there, empty without a task. */
    docked: { type: Boolean, default: false },
    /** A narrow docked pane: title, status, assignees, due, Done and Open only. */
    compact: { type: Boolean, default: false },
    /** Fields and sections switched off with Choose fields… (`lib/task-pane.ts` parts). */
    off: { type: Array, default: () => [] },
    /** Bumped by the page when the task may have changed elsewhere (the large modal closed): the panel reads it again. */
    reloadToken: { type: Number, default: 0 },
  },
  emits: ['close', 'changed', 'move', 'open-full', 'toggle-part'],
  data() {
    panelCount++
    return {
      /** Choose fields… is on: every part shows with its switch. */
      customize: false,
      composerId: `task-detail-composer-${panelCount}`,
      /** The new comment being written, kept while Choose fields… or the compact width hides the comments. */
      commentComposer: { draft: '', internal: false, posting: false },
      composerTaskId: '',
      task: null,
      space: '',
      members: [],
      loading: false,
      error: '',
      saving: false,
      request: 0,
      /** Field saves applied: a quiet refresh that started before one is older than what it shows. */
      saves: 0,
      labels: [],
      epics: [],
      areas: [],
      /** Fields with a save in flight (`status`, `assignees`, ...): each is disabled until its save settles. */
      busyFields: {},
      /** The project has a repository a new issue can go to (reported by `TaskGithubCreate`). */
      githubCreateAvailable: false,
      /** The visible viewport on phones (the on-screen keyboard shrinks it), so the composer stays above it. */
      viewport: null,
    }
  },
  computed: {
    compactParts() {
      return PANE_COMPACT_PARTS
    },
    /** Choose fields…: the parts this task can show (a personal task has no people, epic or labels). */
    paneParts() {
      return panePartsFor(this.isPersonal)
    },
    composerTarget() {
      return `#${this.composerId}`
    },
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
      handler(key) {
        if (this.open) this.load()
        // A docked pane with nothing selected shows its empty state, not the last task.
        else if (!key && this.docked) {
          this.task = null
          this.space = ''
          this.error = ''
        }
      },
    },
    compact(value) {
      if (value) this.customize = false
    },
    'task.id'(id) {
      // Another task starts with an empty comment.
      if (!id || id === this.composerTaskId) return
      this.composerTaskId = id
      this.commentComposer = { draft: '', internal: false, posting: false }
    },
    reloadToken() {
      // Whatever the panel shows (a task, an error, a first read still on its way): the task may have changed.
      if (this.open && this.taskKey) this.load({ quiet: true })
      // Links, epics and handoffs change the agent prompt without changing the task's updatedAt.
      this.$refs.agentCopy?.refresh()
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
    /** A checklist change: the row's `n/m` follows at once. */
    onChecklistChanged(summary) {
      if (!this.task) return
      this.task = { ...this.task, checklist: summary }
      this.$emit('changed', this.task)
    },
    shows(part) {
      return !this.off.includes(part)
    },
    /** Double-click, Enter or ⤢: the page opens the task large. */
    openFull() {
      if (this.task) this.$emit('open-full', { ...this.task, projectId: this.isPersonal ? null : this.space })
    },
    /**
     * Reads the task (its space from the row it was opened from, else from its key) and who can be mentioned. `quiet`:
     * a background refresh of the task shown, which keeps it (and an unsent comment) if the read fails.
     */
    async load({ quiet = false } = {}) {
      const key = this.taskKey
      const wanted = this.taskProject
      if (!key) return
      const request = ++this.request
      let saves = this.saves
      const current = () => request === this.request && this.open && this.taskKey === key && this.taskProject === wanted
      // Another task (another key, or the same key in another space): nothing of the previous one stays shown or
      // actionable while this one loads.
      if (this.task && (this.task.key !== key || (wanted && this.space !== wanted))) {
        this.task = null
        this.space = ''
      }
      // A quiet refresh leaves the fields usable while it reads.
      if (!quiet) this.loading = true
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
        // Saves answered before this read are in it; only one answered after it is newer.
        saves = this.saves
        if (!current()) return
        const project = space !== PERSONAL_SPACE
        // People, labels and epics feed the editable fields; the task shows without them.
        const optional = (path) => (project ? $fetch(`${base}/${path}`).catch(() => null) : Promise.resolve(null))
        const [response, people, labels, epics, areas] = await Promise.all([
          this.readTask(base, id || key, key, space),
          optional('assignees'),
          optional('labels'),
          optional('epics'),
          optional('areas'),
        ])
        if (!current()) return
        // A save answered meanwhile shows something newer than this read.
        if (quiet && saves !== this.saves) return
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
        this.areas = areas?.data || []
      } catch (err) {
        // A quiet refresh keeps the task through a failed read, but not when the task is gone (deleted, no access).
        const gone = (err?.statusCode ?? err?.response?.status) === 404
        if (current() && !(quiet && this.task && !gone)) {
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
        if (this.task?.id === task.id) {
          this.task = response.data
          this.saves++
        }
        this.$emit('changed', response.data)
        // Stage 12A: says what the completion made ready.
        if (status === 'done') toast.success(completionMessage(response.data))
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
    /** New dependency fields of this task (Stage 12A); the list hears it like any change. */
    onDependenciesChanged(fields) {
      if (!this.task) return
      this.task = { ...this.task, ...fields }
      this.$emit('changed', this.task)
    },
    /** A linked task opens in the same panel. */
    openDependency(ref) {
      this.$router.push({
        query: { ...this.$route.query, task: ref.key, taskProject: ref.projectId || PERSONAL_SPACE },
      })
    },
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
        if (this.task?.id === task.id && this.taskApi === url) {
          this.task = response.data
          this.saves++
        }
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
    /** ⋯ → Save to library (Stage 12F): a blueprint made from this task, in the workspace's task library. */
    async saveToLibrary() {
      const api = this.taskApi
      const project = this.isPersonal ? '' : this.space
      try {
        await $fetch(`${api}/save-to-library`, { method: 'POST', body: {} })
        toast.success('Saved to the task library with its checklist and links', {
          action: project
            ? {
                label: 'Edit',
                onClick: () => navigateTo({ path: '/tasks/settings', query: { project, tab: 'library' } }),
              }
            : undefined,
        })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the task to the library'))
      }
    },
    /**
     * ⋯ → Copy agent prompt, through the headless Agent section (the section itself is in the full view). Called
     * straight from the click (no await first), so the clipboard write keeps the click's permission.
     */
    copyAgentPrompt() {
      const agent = this.$refs.agentCopy
      if (agent) agent.copyPrompt()
      else toast.error('Could not copy the agent prompt')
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
