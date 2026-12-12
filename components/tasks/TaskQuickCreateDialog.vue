<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <!--
      Phones: full screen, sized to what the keyboard leaves visible, so the description, its properties and Create
      stay in view while typing. Wider screens: a centred dialog.
    -->
    <DialogContent
      class="flex flex-col gap-0 p-0 sm:max-h-[90dvh] sm:max-w-[560px] max-sm:top-0 max-sm:left-0 max-sm:h-[100dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:data-[state=open]:zoom-in-100 max-sm:data-[state=closed]:zoom-out-100"
      :style="phoneStyle"
    >
      <div class="flex min-h-0 flex-1 flex-col" data-testid="task-create-dialog">
        <DialogHeader class="shrink-0 border-b px-4 py-3 text-left sm:border-0 sm:px-5 sm:pb-0 sm:pt-5">
          <DialogTitle>New task</DialogTitle>
          <DialogDescription class="max-sm:sr-only">
            Describe it; the title is written for you. Ctrl/⌘+Enter creates.
          </DialogDescription>
        </DialogHeader>

        <form id="task-create-form" class="flex min-h-0 flex-1 flex-col" @submit.prevent="submit">
          <div class="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-4">
            <!-- Description first (Stage 11D): the title is suggested from it when none is typed. -->
            <Textarea
              ref="description"
              v-model="description"
              rows="5"
              maxlength="50000"
              placeholder="What needs doing?"
              aria-label="Description"
              class="min-h-[28dvh] resize-none border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 sm:min-h-[140px] sm:text-sm dark:bg-transparent"
              data-testid="task-create-description"
              @keydown.enter.meta.prevent="submit"
              @keydown.enter.ctrl.prevent="submit"
            />

            <!-- The title: written from the description; typing here replaces it. -->
            <div class="space-y-1 border-t pt-3">
              <div class="flex items-center gap-2">
                <Icon
                  :name="suggestionSource === 'ai' ? 'lucide:sparkles' : 'lucide:heading'"
                  class="h-4 w-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  ref="title"
                  v-model="title"
                  :placeholder="suggestedTitle ? suggestedTitle : 'Title (written from the description)'"
                  maxlength="300"
                  aria-label="Title"
                  class="h-8 border-0 bg-transparent px-0 font-medium shadow-none focus-visible:ring-0 dark:bg-transparent"
                  data-testid="task-create-title"
                />
              </div>
              <p
                v-if="!title.trim() && suggestedTitle"
                class="flex flex-wrap items-center gap-1 pl-6 text-xs text-muted-foreground"
                data-testid="task-create-title-hint"
              >
                <template v-if="suggesting">Writing a title…</template>
                <template v-else-if="suggestionSource === 'ai'">Title written by AI. Tap to change it.</template>
                <template v-else>Title from your first sentence. Tap to change it.</template>
                <button
                  v-if="!suggesting && suggestionSource !== 'ai'"
                  type="button"
                  class="ml-1 underline underline-offset-2 hover:text-foreground"
                  data-testid="task-create-write-title"
                  @click="requestSuggestion({ retry: true })"
                >
                  Write title
                </button>
              </p>
            </div>

            <!-- Properties as compact pills; native selects open the phone's own picker (no keyboard). -->
            <div class="flex flex-wrap items-center gap-1.5 border-t pt-3" data-testid="task-create-properties">
              <label v-if="projectOptions.length" :class="pillClass">
                <Icon name="lucide:folder" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Project</span>
                <select
                  v-model="destination"
                  :class="pillSelectClass"
                  :disabled="saving"
                  data-testid="task-create-project"
                >
                  <option v-if="!destination" value="" disabled>Choose where it goes</option>
                  <option v-for="option in projectOptions" :key="option.id" :value="option.id">
                    {{ option.label }}
                  </option>
                  <option v-if="allowPersonal" value="personal">Personal (only you)</option>
                </select>
              </label>
              <label v-else-if="allowPersonal && projectId !== 'personal'" :class="pillClass">
                <Icon name="lucide:folder" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Where</span>
                <select
                  v-model="destination"
                  :class="pillSelectClass"
                  :disabled="saving"
                  data-testid="task-create-destination"
                >
                  <option :value="projectId">{{ projectName || 'This project' }}</option>
                  <option value="personal">Personal (only you)</option>
                </select>
              </label>
              <label :class="pillClass">
                <span class="sr-only">Status</span>
                <select v-model="status" :class="pillSelectClass" data-testid="task-create-status">
                  <option v-for="option in statuses" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label :class="pillClass">
                <Icon name="lucide:signal" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Priority</span>
                <select v-model="priority" :class="pillSelectClass" data-testid="task-create-priority">
                  <option v-for="option in priorities" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label :class="pillClass">
                <span class="sr-only">Type</span>
                <select v-model="type" :class="pillSelectClass" data-testid="task-create-type">
                  <option v-for="option in types" :key="option.value" :value="option.value">{{ option.label }}</option>
                </select>
              </label>
              <label :class="pillClass">
                <Icon name="lucide:calendar" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Due date</span>
                <input
                  v-model="dueDate"
                  type="date"
                  :class="[pillSelectClass, !dueDate && 'text-muted-foreground']"
                  data-testid="task-create-due"
                />
              </label>
              <label :class="pillClass">
                <Icon name="lucide:repeat" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Repeat</span>
                <select v-model="repeat" :class="pillSelectClass" data-testid="task-create-repeat">
                  <option value="">Does not repeat</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </label>
              <label v-if="shownEpics.length && !isPersonal" :class="pillClass">
                <Icon name="lucide:layers" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="sr-only">Epic</span>
                <select v-model="epicId" :class="pillSelectClass" data-testid="task-create-epic">
                  <option value="">No epic</option>
                  <option v-for="epic in shownEpics" :key="epic.id" :value="epic.id">
                    {{ epic.key }} {{ epic.title }}
                  </option>
                </select>
              </label>
              <template v-if="shownLabels && !isPersonal">
                <div class="contents" data-testid="task-create-labels">
                  <TaskLabelChip
                    v-for="label in chosenLabels"
                    :key="label.id"
                    :label="label"
                    removable
                    :disabled="saving"
                    @remove="labelIds = labelIds.filter((id) => id !== label.id)"
                  />
                  <TaskLabelPicker
                    :key="destination"
                    :labels="shownLabels"
                    :selected="labelIds"
                    :api="`/api/tasks/projects/${destination}`"
                    testid="task-create-label-picker"
                    :disabled="saving"
                    @change="onLabelsChanged"
                    @created="onLabelCreated"
                    @creating="labelCreating = $event"
                  />
                </div>
              </template>
            </div>

            <p v-if="listsError && !isPersonal" class="text-xs text-destructive" data-testid="task-create-lists-error">
              {{ listsError }}
              <button type="button" class="underline" @click="loadLists(true)">Retry</button>
            </p>

            <!-- Assignees: tap people to assign. A personal task is only yours; Assign people moves it to the team. -->
            <div v-if="shownMembers.length && !isPersonal" class="space-y-1.5 border-t pt-3">
              <p class="text-xs text-muted-foreground">Assignees</p>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="person in shownMembers"
                  :key="person.userId"
                  type="button"
                  :aria-pressed="assigneeIds.includes(person.userId)"
                  :class="[
                    'inline-flex h-8 items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-[13px] transition-colors',
                    assigneeIds.includes(person.userId)
                      ? 'border-primary bg-primary-soft font-medium text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  ]"
                  :data-testid="`task-create-assignee-${person.userId}`"
                  @click="toggleAssignee(person.userId)"
                >
                  <TaskAssignees :assignees="[{ id: person.userId, name: person.name, image: person.image }]" />
                  <span class="max-w-[10rem] truncate">{{ person.name }}</span>
                  <Icon
                    v-if="assigneeIds.includes(person.userId)"
                    name="lucide:check"
                    class="h-3.5 w-3.5 text-primary"
                  />
                </button>
              </div>
            </div>
            <div
              v-else-if="isPersonal && teamDestination"
              class="flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground"
              data-testid="task-create-personal-assign"
            >
              <span>Personal tasks are only yours.</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7 gap-1.5"
                @click="destination = teamDestination"
              >
                <Icon name="lucide:user-plus" class="h-3.5 w-3.5" />
                Assign people
              </Button>
            </div>

            <!-- On by default when the project has a repository that takes new issues. -->
            <div
              v-if="githubConnections.length && !isPersonal"
              class="flex items-center gap-2 border-t pt-3"
              data-testid="task-create-github"
            >
              <Icon name="lucide:github" class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <Label for="task-create-github-issue" class="text-[13px] font-normal">Create GitHub issue</Label>
                <label
                  v-if="createIssue && githubConnections.length > 1"
                  :class="pillClass"
                  data-testid="task-create-github-repo-pill"
                >
                  <span class="sr-only">Repository</span>
                  <select
                    v-model="githubConnectionId"
                    :class="pillSelectClass"
                    :disabled="saving"
                    data-testid="task-create-github-repo"
                  >
                    <option v-for="item in githubConnections" :key="item.id" :value="item.id">
                      {{ item.repoFullName }}
                    </option>
                  </select>
                </label>
                <span
                  v-else-if="createIssue"
                  class="truncate text-xs text-muted-foreground"
                  data-testid="task-create-github-repo-name"
                  >in {{ githubConnections[0].repoFullName }}</span
                >
              </div>
              <Switch
                id="task-create-github-issue"
                v-model="createIssue"
                :disabled="saving"
                data-testid="task-create-github-issue"
              />
            </div>

            <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
          </div>

          <div
            class="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3 sm:px-5"
            :class="keyboardUp ? '' : 'max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'"
          >
            <Button
              type="button"
              variant="outline"
              class="max-sm:hidden"
              :disabled="saving"
              @click="onOpenChange(false)"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              class="max-sm:flex-1"
              :disabled="!finalTitle || !destination || saving || labelCreating || defaultsPending"
              data-testid="task-create-submit"
            >
              <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Create task
            </Button>
          </div>
        </form>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { titleFromDescription } from '~/lib/task-title'
import { toast } from 'vue-sonner'
import { apiErrorCode, apiErrorMessage } from '~/lib/api-error'
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '~/lib/tasks'
import { markTasksPresent } from '~/lib/tasks-presence'
import { loadGithubConnections, rememberGithubConnection, usableGithubConnections } from '~/lib/task-github'
import { rememberCreateProject, taskCreateChoices } from '~/lib/task-create-target'
import { watchPhoneScreen, watchVisualViewport } from '~/lib/task-page-screen'

const PILL_CLASS =
  'inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border bg-background pl-2.5 pr-1 text-[13px] focus-within:ring-2 focus-within:ring-ring'
const PILL_SELECT_CLASS =
  'h-8 min-w-0 max-w-[12rem] truncate bg-transparent pr-1.5 text-[13px] text-foreground outline-none disabled:opacity-50'

/**
 * Quick-create, description first: the title is written from it (typed titles win). Full screen on phones. Type, priority, status, due date, repeat, epic, labels and assignees, then POST to the
 * project's tasks, or to the caller's personal tasks when "Personal" is picked (or `projectId` is `personal`). "Create
 * GitHub issue" (07B, a switch that is on by default) asks for an issue in one of the project's connected repositories
 * right after.
 *
 * With `projectChoices` the dialog has a Project field: `projectId` is only the first pick. `members`, `epics` and
 * `labels` belong to `listsProjectId` (default `projectId`); for any other project the dialog loads that project's
 * epics, assignable people and labels itself, and drops choices the newly picked project does not have. The GitHub
 * repositories always follow the picked project.
 */
/** The longest the dialog waits for a title (the server answers within its own 3 s deadline). */
const SUGGEST_WAIT_MS = 5_000

export default {
  name: 'TaskQuickCreateDialog',
  props: {
    open: { type: Boolean, default: false },
    projectId: { type: String, required: true },
    members: { type: Array, default: () => [] },
    defaultStatus: { type: String, default: 'backlog' },
    epics: { type: Array, default: () => [] },
    /** The project's labels; null hides the Labels field (pages that do not load them). */
    labels: { type: Array, default: null },
    /** Labels a new task starts with (e.g. the board's label filter). */
    defaultLabelIds: { type: Array, default: () => [] },
    defaultEpicId: { type: String, default: '' },
    /** Label names to start with in a project whose lists the dialog loads itself (labels match by name). */
    defaultLabelNames: { type: Array, default: () => [] },
    /** The page is still loading what `defaultLabelNames` / `defaultEpicId` are resolved from. */
    defaultsLoading: { type: Boolean, default: false },
    projectName: { type: String, default: '' },
    /** Offer "Personal" next to the project (`projectId` may also be `personal` itself). */
    allowPersonal: { type: Boolean, default: false },
    /**
     * Title offered only while the destination is Personal (an Inbox conversation's subject: project members who
     * cannot open the inbox must not read it on the board). Cleared on switching to a project unless edited.
     */
    personalTitle: { type: String, default: '' },
    /** Links the new task to this Inbox conversation. */
    inboxConversationId: { type: String, default: '' },
    /** Text the description starts with (the command palette's "Create task" from a search). */
    initialDescription: { type: String, default: '' },
    /** A title to start with in a project (Stage 12I: a missing task suggested by Plan with AI). */
    initialTitle: { type: String, default: '' },
    /** Projects to offer in a Project field (`{ id, name, organizationId?, organizationName?, modules? }`). */
    projectChoices: { type: Array, default: () => [] },
    /** The workspace the `none` (No project) choice belongs to; it is created there on first use. */
    workspaceId: { type: String, default: '' },
    /** Moves as soon as the page announces a workspace switch (before `workspaceId` follows). */
    switchGeneration: { type: Number, default: 0 },
    /** The project `members`, `epics` and `labels` belong to; null means `projectId`, '' means none. */
    listsProjectId: { type: String, default: null },
  },
  emits: ['update:open', 'created', 'label-created'],
  data() {
    return {
      title: '',
      type: 'task',
      priority: 'none',
      status: this.defaultStatus,
      assigneeIds: [],
      labelIds: [],
      // A label is being created from the picker: the task waits for it.
      labelCreating: false,
      epicId: '',
      dueDate: '',
      repeat: '',
      destination: this.projectId,
      // Mounted already open (a page opened with `?new=1`): the open watcher does not run, so start from the prop here.
      description: this.open ? this.initialDescription.slice(0, 50_000) : '',
      // The workspace the choices were offered for when the dialog opened (No project is made there, never in one
      // another tab switched to meanwhile).
      openedWorkspaceId: '',
      // The workspace changed under an open dialog: a new destination must be picked before Create.
      destinationStale: false,
      // The title suggested for a description (`{ for, title, source }`, POST /api/tasks/title-suggestion).
      aiSuggestion: null,
      suggesting: false,
      // The request in flight (`{ key, promise }`): Create and Write title share it instead of asking twice.
      suggestPending: null,
      suggestRequest: 0,
      // Whether the page's default epic and labels were offered for this opening (loaded lists only).
      defaultsApplied: false,
      // Epics, assignable people and labels of a picked project other than `listsProjectId`.
      loadedEpics: [],
      loadedMembers: [],
      loadedLabels: [],
      // Labels made inline in this dialog (the page's list catches up through label-created).
      createdLabelIds: [],
      listsFor: '',
      listsRequest: 0,
      listsError: '',
      githubRequest: 0,
      saving: false,
      error: null,
      githubConnections: [],
      /** The running (or last) repository load, which Create waits for. */
      githubLoad: null,
      githubConnectionId: '',
      createIssue: true,
      pillClass: PILL_CLASS,
      pillSelectClass: PILL_SELECT_CLASS,
      // Phones: the visible viewport (the keyboard leaves out its `inset`), so the dialog fits above the keyboard.
      phone: false,
      viewport: null,
      types: TASK_TYPES.map((value) => ({ value, label: TASK_TYPE_LABELS[value] })),
      priorities: TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] })),
      // Waiting needs a reason and a date: set it on the task once it exists (Stage 12A).
      statuses: TASK_STATUSES.filter((value) => value !== 'waiting').map((value) => ({
        value,
        label: TASK_STATUS_LABELS[value],
      })),
    }
  },
  computed: {
    /** The phone dialog takes the visible part of the screen, so Create sits just above the keyboard. */
    phoneStyle() {
      if (!this.phone || !this.viewport) return undefined
      return { height: `${this.viewport.height}px`, top: `${this.viewport.offsetTop}px` }
    },
    keyboardUp() {
      return Boolean(this.phone && this.viewport && this.viewport.inset > 0)
    },
    /** Where a personal task goes to be assigned: the first project offered (No project on the Tasks page). */
    teamDestination() {
      if (this.projectOptions.length) return this.projectOptions[0].id
      return this.projectId && this.projectId !== 'personal' ? this.projectId : ''
    },
    isPersonal() {
      return this.destination === 'personal'
    },
    projectOptions() {
      const options = taskCreateChoices(this.projectChoices)
      // The project the dialog opened for stays pickable even when the list does not carry it.
      if (options.length && this.projectId !== 'personal' && !options.some((option) => option.id === this.projectId)) {
        options.unshift({ id: this.projectId, label: this.projectName || 'This project' })
      }
      return options
    },
    propsProjectId() {
      return this.listsProjectId === null ? this.projectId : this.listsProjectId
    },
    /** The title the description gives when none is typed: the AI's for this exact text, else its first sentence. */
    suggestedTitle() {
      if (this.aiSuggestion && this.aiSuggestion.for === this.description.trim()) return this.aiSuggestion.title
      return titleFromDescription(this.description)
    },
    suggestionSource() {
      return this.aiSuggestion && this.aiSuggestion.for === this.description.trim() ? this.aiSuggestion.source : ''
    },
    /** What Create sends as the title: the typed one, else the description's first sentence. */
    finalTitle() {
      return this.title.trim() || this.suggestedTitle
    },
    /**
     * The page's default epic or labels are still waiting for the opening project's lists: Create waits too, so the
     * task does not leave the view it was made in.
     */
    defaultsPending() {
      const loads = this.destination && this.destination !== 'personal' && this.destination !== 'none'
      if (!loads || this.usesPropLists || this.destination !== this.projectId) return false
      // The page is still resolving its filter's labels: Create waits for the names, not just for the lists.
      if (this.defaultsLoading) return true
      const wanted = Boolean(this.defaultEpicId) || this.defaultLabelNames.length > 0
      return wanted && !this.defaultsApplied
    },
    usesPropLists() {
      return Boolean(this.propsProjectId) && this.destination === this.propsProjectId
    },
    listsReady() {
      return this.usesPropLists || this.listsFor === this.destination
    },
    shownEpics() {
      if (this.isPersonal) return []
      return this.usesPropLists ? this.epics : this.listsFor === this.destination ? this.loadedEpics : []
    },
    shownMembers() {
      if (this.isPersonal) return []
      return this.usesPropLists ? this.members : this.listsFor === this.destination ? this.loadedMembers : []
    },
    /** The picked project's labels; null hides the field (a page that does not load them, or still loading). */
    shownLabels() {
      // No project before it exists has no labels to pick from (nor a place to create one).
      if (this.isPersonal || this.destination === 'none') return null
      if (this.usesPropLists) return this.labels
      return this.listsFor === this.destination ? this.loadedLabels : null
    },
    chosenLabels() {
      return (this.shownLabels || []).filter((label) => this.labelIds.includes(label.id))
    },
  },
  watch: {
    // A label deleted meanwhile (the list refreshes on tasks.changed) leaves the selection instead of failing the create.
    shownLabels(list) {
      if (!list) return
      const known = new Set(list.map((label) => label.id))
      if (this.labelIds.some((id) => !known.has(id))) this.labelIds = this.labelIds.filter((id) => known.has(id))
    },
    destination(value, previous) {
      // Back on the page's own project: its default labels and epic are offered again once its lists are known.
      if (value && value !== previous && value === this.projectId) {
        this.defaultsApplied = false
        if (this.listsFor === value) this.$nextTick(() => this.applyLoadedDefaults(value))
      }
      if (value && this.destinationStale) {
        this.destinationStale = false
        this.error = null
      }
      if (previous !== undefined && value !== previous) this.onProjectChanged()
      const offered = this.personalTitle.slice(0, 300)
      if (!offered) return
      if (value === 'personal' && !this.title.trim()) this.title = offered
      else if (value !== 'personal' && this.title === offered) this.title = ''
    },
    /** Names resolved after the lists arrived are applied then (unless labels were already picked). */
    defaultLabelNames(next, previous) {
      if (!this.open || JSON.stringify(next) === JSON.stringify(previous)) return
      if (this.listsFor === this.destination && this.destination === this.projectId) {
        this.defaultsApplied = false
        this.applyLoadedDefaults(this.destination)
      }
    },
    switchGeneration() {
      // A switch is under way: no title request runs on for the workspace being left.
      if (this.open) this.cancelSuggestion()
    },
    workspaceId(value) {
      if (!this.open || value === this.openedWorkspaceId) return
      // The page's first workspace answer (the dialog opened before it arrived) is not a switch.
      if (!this.openedWorkspaceId) {
        this.openedWorkspaceId = value
        if (this.destination === 'none') this.loadLists(true)
        return
      }
      // The choices now belong to another workspace: nothing chosen for the old one is kept, and no title request
      // for the old one runs on (or is charged to) the new one.
      this.openedWorkspaceId = value
      this.cancelSuggestion()
      this.suggesting = false
      this.aiSuggestion = null
      if (this.destination !== 'personal') {
        this.destination = ''
        this.destinationStale = true
        this.error = 'The workspace changed. Choose where the task goes again.'
      }
    },
    open(value) {
      this.stopViewport?.()
      this.stopViewport = null
      this.viewport = null
      if (value && this.phone) this.stopViewport = watchVisualViewport((viewport) => (this.viewport = viewport))
      if (!value) {
        this.listsRequest++
        this.githubRequest++
        this.cancelSuggestion()
        return
      }
      this.aiSuggestion = null
      this.suggesting = false
      this.openedWorkspaceId = this.workspaceId
      this.destinationStale = false
      this.destination = this.projectId
      this.defaultsApplied = false
      this.description = this.initialDescription.slice(0, 50_000)
      this.title = this.projectId === 'personal' ? this.personalTitle.slice(0, 300) : this.initialTitle.slice(0, 300)
      this.type = 'task'
      this.priority = 'none'
      this.status = this.defaultStatus
      this.assigneeIds = []
      // Default labels and epic belong to the page's own project.
      this.labelIds = this.usesPropLists ? [...this.defaultLabelIds] : []
      this.labelCreating = false
      this.createdLabelIds = []
      this.dueDate = ''
      this.repeat = ''
      this.epicId =
        this.usesPropLists && this.epics.some((epic) => epic.id === this.defaultEpicId) ? this.defaultEpicId : ''
      this.error = null
      this.createIssue = true
      this.loadGithub()
      this.loadLists()
      // Lists already loaded for this project: the defaults apply now.
      if (this.listsFor === this.destination) this.applyLoadedDefaults(this.destination)
      this.$nextTick(() => {
        // A prefilled title (an Inbox subject) keeps the title focused; otherwise writing starts with the description.
        const field = this.title ? this.$refs.title : this.$refs.description
        field?.$el?.focus?.()
      })
    },
  },
  mounted() {
    this.stopWatchingScreen = watchPhoneScreen((phone) => {
      this.phone = phone
      if (!phone) {
        this.stopViewport?.()
        this.stopViewport = null
        this.viewport = null
      } else if (this.open && !this.stopViewport) {
        this.stopViewport = watchVisualViewport((viewport) => (this.viewport = viewport))
      }
    })
  },
  beforeUnmount() {
    this.stopWatchingScreen?.()
    this.stopViewport?.()
    this.gone = true
    this.cancelSuggestion()
  },
  methods: {
    /** The picked project's connected repositories (an answer for a project no longer picked is dropped). */
    loadGithub() {
      const projectId = this.destination
      const request = ++this.githubRequest
      this.githubConnections = []
      this.githubConnectionId = ''
      // Kept so Create can wait for it: the issue switch is on by default, and a fast Create must not skip the issue.
      this.githubLoad = (async () => {
        if (!projectId || projectId === 'personal' || projectId === 'none') return
        const usable = usableGithubConnections(await loadGithubConnections(projectId))
        if (request !== this.githubRequest || projectId !== this.destination) return
        this.githubConnections = usable
        this.githubConnectionId = rememberGithubConnection(projectId, usable)
      })().catch(() => {})
      return this.githubLoad
    },
    /** Only labels of the picked project are kept (a picker answer may land after a project switch). */
    onLabelsChanged(ids) {
      const known = new Set([...(this.shownLabels || []).map((label) => label.id), ...this.createdLabelIds])
      this.labelIds = ids.filter((id) => known.has(id))
    },
    /**
     * A label made inline belongs to the project it was made in: it joins that project's list here, and the page only
     * hears about it when it is the page's own project. One made for a project no longer picked is left out.
     */
    onLabelCreated(label) {
      if (!label || (label.projectId && label.projectId !== this.destination)) return
      this.createdLabelIds = [...this.createdLabelIds, label.id]
      if (this.usesPropLists) this.$emit('label-created', label)
      else if (this.listsFor === this.destination && !this.loadedLabels.some((item) => item.id === label.id)) {
        this.loadedLabels = [...this.loadedLabels, label]
      }
    },
    /** Another project was picked: its own lists and repositories load, and choices it does not have are dropped. */
    onProjectChanged() {
      this.createIssue = true
      this.loadGithub()
      this.loadLists()
      this.dropMissingChoices()
    },
    dropMissingChoices() {
      if (this.isPersonal) return
      // Lists still loading: dropped once they arrive (loadLists calls this again).
      if (!this.listsReady) return
      if (this.epicId && !this.shownEpics.some((epic) => epic.id === this.epicId)) this.epicId = ''
      const people = new Set(this.shownMembers.map((person) => person.userId))
      this.assigneeIds = this.assigneeIds.filter((id) => people.has(id))
      const labels = new Set((this.shownLabels || []).map((label) => label.id))
      this.labelIds = this.labelIds.filter((id) => labels.has(id))
    },
    /**
     * The page's default epic and labels (its filters), once the opening destination's lists are in: only those of
     * that project, and only while nothing was picked yet.
     */
    applyLoadedDefaults(projectId) {
      if (projectId !== this.projectId || this.defaultsApplied) return
      this.defaultsApplied = true
      if (!this.epicId && this.loadedEpics.some((epic) => epic.id === this.defaultEpicId)) {
        this.epicId = this.defaultEpicId
      }
      if (!this.labelIds.length) {
        const names = new Set(this.defaultLabelNames.map((name) => String(name).toLowerCase()))
        const known = new Set(this.loadedLabels.map((label) => label.id))
        this.labelIds = this.loadedLabels
          .filter((label) => names.has(label.name.toLowerCase()) || this.defaultLabelIds.includes(label.id))
          .map((label) => label.id)
          .filter((id) => known.has(id))
      }
    },
    async loadLists(force = false) {
      const projectId = this.destination
      // No project before it exists is read again on every load: its people depend on the active workspace.
      if (!force && projectId && projectId !== 'none' && this.listsFor === projectId && !this.listsError) return
      // Any answer still on its way is for a project no longer picked (or the dialog closed): it is dropped.
      const request = ++this.listsRequest
      this.listsError = ''
      if (!projectId || projectId === 'personal' || this.usesPropLists) return
      this.listsFor = ''
      // No project before it exists (`none`) has no epics or labels yet, but everyone in the workspace can be
      // assigned (it is open to every member).
      if (projectId === 'none') {
        try {
          const response = await $fetch('/api/tasks/list', { query: { project: 'none', people: '1', limit: '1' } })
          if (request !== this.listsRequest || this.destination !== projectId) return
          // Another workspace became active meanwhile: its people are not offered here.
          const data = response?.data || {}
          const sameWorkspace = !this.openedWorkspaceId || data.organizationId === this.openedWorkspaceId
          this.loadedMembers = sameWorkspace
            ? (data.people || []).map((person) => ({ userId: person.id, name: person.name, image: person.image }))
            : []
        } catch (err) {
          if (request !== this.listsRequest || this.destination !== projectId) return
          this.loadedMembers = []
          this.assigneeIds = []
          this.listsError = apiErrorMessage(err, 'Could not load the people of the workspace.')
        }
        this.loadedEpics = []
        this.loadedLabels = []
        this.listsFor = projectId
        this.dropMissingChoices()
        return
      }
      try {
        const base = `/api/tasks/projects/${encodeURIComponent(projectId)}`
        const [epics, people, labels] = await Promise.all([
          $fetch(`${base}/epics`),
          $fetch(`${base}/assignees`),
          $fetch(`${base}/labels`),
        ])
        if (request !== this.listsRequest || this.destination !== projectId) return
        this.loadedEpics = epics?.data || []
        this.loadedMembers = people?.data || []
        this.loadedLabels = labels?.data || []
        this.listsFor = projectId
        this.applyLoadedDefaults(projectId)
        this.dropMissingChoices()
      } catch (err) {
        if (request !== this.listsRequest || this.destination !== projectId) return
        // No lists, no defaults: Create is not held back for them.
        this.defaultsApplied = true
        this.loadedEpics = []
        this.loadedMembers = []
        this.loadedLabels = []
        // Without the lists nothing project-specific is sent.
        this.epicId = ''
        this.assigneeIds = []
        this.labelIds = []
        this.listsError = apiErrorMessage(err, 'Could not load the project’s epics, people and labels.')
      }
    },
    /** The task exists; its issue is asked for separately, so a refusal there never loses the task. */
    async requestIssue(task, destination, connectionId) {
      try {
        await $fetch(`/api/tasks/projects/${destination}/${task.id}/github/issue`, {
          method: 'POST',
          body: { connectionId },
        })
        rememberGithubConnection(destination, this.githubConnections, connectionId)
      } catch (err) {
        toast.error(apiErrorMessage(err, `${task.key} was created, but its GitHub issue was not`))
      }
    },
    /** The dialog stays open while a create is in flight, so its result always lands in this dialog. */
    onOpenChange(value) {
      if (!value && this.saving) return
      this.$emit('update:open', value)
    },
    toggleAssignee(userId) {
      this.assigneeIds = this.assigneeIds.includes(userId)
        ? this.assigneeIds.filter((id) => id !== userId)
        : [...this.assigneeIds, userId]
    },
    /**
     * Asks the AI for a title for the description as it is now: only on the person's action (Write title, or Create
     * with the title left empty), never while typing. Answers for an older text are dropped; a failure leaves the
     * first sentence (the server falls back to it itself when the AI cannot answer).
     */
    /** Stops a title request in flight (the server then stops asking the provider) and forgets it. */
    cancelSuggestion() {
      this.suggestRequest++
      this.suggestPending?.controller.abort()
      this.suggestPending = null
      this.suggesting = false
    },
    requestSuggestion(options = {}) {
      const text = this.description.trim()
      // Only for a confirmed destination: its workspace's key and budget are used.
      if (!text || !this.open || !this.destination || this.destinationStale) return Promise.resolve()
      // An AI title for this text is kept; Write title again after a fallback asks again.
      const cached = this.aiSuggestion?.for === text
      if (cached && !(options.retry && this.aiSuggestion.source !== 'ai')) return Promise.resolve()
      const key = `${this.destination}|${text}`
      if (this.suggestPending?.key === key) return this.suggestPending.promise
      const request = ++this.suggestRequest
      this.suggesting = true
      const controller = new AbortController()
      const promise = $fetch('/api/tasks/title-suggestion', {
        method: 'POST',
        body: {
          description: text,
          ...(this.destination ? { projectId: this.destination } : {}),
          ...(this.openedWorkspaceId ? { organizationId: this.openedWorkspaceId } : {}),
        },
        // A signal turns ofetch's own timeout off: the wait limit is part of the signal instead.
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(SUGGEST_WAIT_MS)]),
      })
        .then((response) => {
          if (request !== this.suggestRequest) return
          const { title, source } = response.data || {}
          if (title) this.aiSuggestion = { for: text, title, source }
        })
        .catch(() => {
          // The first sentence stays the suggestion.
        })
        .finally(() => {
          if (request === this.suggestRequest) {
            this.suggesting = false
            this.suggestPending = null
          }
        })
      this.suggestPending = { key, promise, controller }
      return promise
    },
    async submit() {
      if (this.saving || this.labelCreating || this.defaultsPending) return
      // No title typed: the suggestion for exactly this description, asked now if it is not here yet. If the text
      // changes while it is written, nothing is created: the person sees the new suggestion and presses Create again.
      const asked = this.description.trim()
      // The workspace this Create is for: a switch (even only announced) or leaving the page while it waits for a
      // title or No project stops it.
      const workspace = this.openedWorkspaceId
      const generation = this.switchGeneration
      const stillFor = () => !this.gone && this.openedWorkspaceId === workspace && this.switchGeneration === generation
      if (!this.title.trim() && asked && this.aiSuggestion?.for !== asked) {
        this.saving = true
        try {
          await this.requestSuggestion()
        } finally {
          this.saving = false
        }
        if (this.description.trim() !== asked || !stillFor()) return
      }
      const title = this.finalTitle
      // What was typed when Create was pressed (the fields stay editable while No project is made).
      const description = this.description.trim()
      if (!title || !this.destination || this.saving || this.labelCreating || this.defaultsPending) return
      this.saving = true
      this.error = null
      // What was chosen when Create was pressed: the dialog's fields may change while the requests run.
      let destination = this.destination
      // The picked project's repositories, once loaded (asked now if nothing asked yet).
      if (this.createIssue && destination !== 'personal' && destination !== 'none') {
        await (this.githubLoad || this.loadGithub())
        if (this.destination !== destination || !stillFor()) {
          this.saving = false
          return
        }
      }
      // Only a repository offered for the picked project.
      const issueConnectionId =
        this.createIssue &&
        destination !== 'personal' &&
        this.githubConnections.some((item) => item.id === this.githubConnectionId)
          ? this.githubConnectionId
          : ''
      try {
        // No project is created the first time a task goes there (Stage 11).
        if (destination === 'none') {
          // The workspace the choice was offered for, never whatever another tab made active since.
          if (!workspace) throw new Error('No project is not ready yet. Try again.')
          const created = await $fetch('/api/tasks/workspace-project', {
            method: 'POST',
            body: { organizationId: workspace },
          })
          if (!stillFor()) throw new Error('The workspace changed. Choose where the task goes again.')
          destination = created.data.id
        }
        // Personal tasks have no assignees, labels or epic.
        const response = await $fetch(`/api/tasks/projects/${destination}`, {
          method: 'POST',
          body: {
            title,
            ...(description ? { description } : {}),
            type: this.type,
            priority: this.priority,
            status: this.status,
            ...(this.dueDate ? { dueDate: this.dueDate } : {}),
            ...(this.repeat ? { recurrence: { freq: this.repeat, interval: 1 } } : {}),
            ...(this.inboxConversationId ? { inboxConversationId: this.inboxConversationId } : {}),
            // Only choices of the picked project (its lists may still be loading after a switch).
            ...(this.isPersonal || !this.listsReady ? {} : { assigneeIds: this.assigneeIds }),
            ...(this.isPersonal || !this.listsReady || !this.labelIds.length ? {} : { labelIds: this.labelIds }),
            ...(this.epicId && !this.isPersonal && this.listsReady ? { epicId: this.epicId } : {}),
          },
        })
        toast.success(`Created ${response.data.key}`)
        if (issueConnectionId) await this.requestIssue(response.data, destination, issueConnectionId)
        // A first personal task makes My tasks and Personal tasks worth showing in the sidebar.
        if (this.isPersonal) markTasksPresent()
        else if (this.projectOptions.length) rememberCreateProject(destination)
        this.$emit('created', response.data)
        this.$emit('update:open', false)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not create the task')
        if (apiErrorCode(err) === 'UNKNOWN_LABEL') await this.pruneDeletedLabels()
      } finally {
        this.saving = false
      }
    },
    /** A label was deleted meanwhile: drop it from the selection (the rest of the draft stays) so a retry works. */
    async pruneDeletedLabels() {
      try {
        const response = await $fetch(`/api/tasks/projects/${this.destination}/labels`)
        const known = new Set((response.data || []).map((label) => label.id))
        this.labelIds = this.labelIds.filter((id) => known.has(id))
        this.error = 'A label was deleted meanwhile and has been removed. Create the task again.'
      } catch {
        // Keep the error shown; the user can remove the label by hand.
      }
    },
  },
}
</script>
