<template>
  <PageContainer :width="embedded ? 'full' : 'narrow'" data-testid="task-page">
    <PageHeader :title="task ? task.key : routeKey" :back-to="embedded ? null : backTo" back-label="Back to tasks">
      <template #actions>
        <TaskFollowButton v-if="task && !isPersonal" ref="follow" :api="taskApi" />
        <Button
          v-if="task && isPersonal"
          variant="outline"
          :disabled="busy || moving"
          data-testid="task-move-to-project"
          @click="openMoveToProject"
        >
          <Icon name="lucide:folder-input" class="mr-2 h-4 w-4" />
          Move to project
        </Button>
        <Button
          v-if="task && canMove"
          variant="outline"
          :disabled="busy || moving"
          data-testid="task-move"
          @click="openMove()"
        >
          <Icon name="lucide:folder-input" class="mr-2 h-4 w-4" />
          Move
        </Button>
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
        <TaskChecklist
          :api="taskApi"
          :github-linked="Boolean(task.github)"
          :remote-summary="task.checklist"
          @changed="onChecklistChanged"
        />
        <div class="space-y-1" @focusin="onDescriptionFocusIn" @focusout="onDescriptionFocusOut">
          <div class="flex items-center justify-between gap-2">
            <Label for="task-description">Description</Label>
            <Button
              v-if="!showDescriptionEditor"
              type="button"
              variant="ghost"
              size="sm"
              class="h-7 px-2 text-xs text-muted-foreground"
              data-testid="task-description-edit"
              @click="editDescription"
            >
              <Icon name="lucide:pencil" class="mr-1.5 h-3.5 w-3.5" />Edit
            </Button>
          </div>
          <!-- Stage 12K: the AI summary of a long description, while it was written from the text shown. -->
          <TaskDescriptionSummary v-if="!showDescriptionEditor && descriptionSummary" :summary="descriptionSummary" />
          <!-- Read as markdown; a tap (not on a link or image) edits it. Clamped (Show more) under a summary. -->
          <TaskDescriptionClamp
            v-if="!showDescriptionEditor"
            :lines="descriptionSummary ? 6 : 0"
            :reset-key="task.id"
            testid="task-description-clamp"
          >
            <TaskMentionText
              class="cursor-text rounded-md border border-transparent px-3 py-2 hover:border-input"
              :text="draft.description"
              :members="members"
              data-testid="task-description-preview"
              @click="onDescriptionViewClick"
            />
          </TaskDescriptionClamp>
          <TaskMentionTextarea
            v-else
            id="task-description"
            ref="descriptionEditor"
            v-model="draft.description"
            :members="isPersonal ? [] : members"
            :mention-note="mentionNote"
            accept-images
            textarea-class="min-h-[240px]"
            :placeholder="
              isPersonal
                ? 'Add details or steps (markdown).'
                : 'Add details, steps or acceptance criteria (markdown). Type @ to mention someone.'
            "
            testid="task-description"
            @blur="saveDescription"
            @images="onDescriptionImages"
          />
          <div class="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-7 px-2 text-xs text-muted-foreground"
              :disabled="imageUploads > 0"
              data-testid="task-description-add-image"
              @mousedown.prevent
              @click="$refs.imageInput?.click()"
            >
              <Icon
                :name="imageUploads > 0 ? 'lucide:loader-2' : 'lucide:image-plus'"
                :class="['mr-1.5 h-3.5 w-3.5', imageUploads > 0 ? 'animate-spin' : '']"
              />
              {{ imageUploads > 0 ? 'Uploading…' : 'Add image' }}
            </Button>
            <span class="text-xs text-muted-foreground">or paste or drop one into the description</span>
            <input
              ref="imageInput"
              type="file"
              :accept="imageAccept"
              multiple
              class="sr-only"
              tabindex="-1"
              aria-hidden="true"
              data-testid="task-description-image-input"
              @change="onPickImages"
            />
          </div>
          <TaskMentionText
            v-if="showDescriptionEditor && descriptionHasMentions"
            class="rounded-md bg-muted/40 p-2 text-muted-foreground"
            :text="task.description"
            :members="members"
            data-testid="task-description-preview"
          />
        </div>
        <TaskFeedbackLinks
          v-if="!isPersonal"
          ref="feedback"
          :api="taskApi"
          :project-id="project.id"
          :project-slug="project.slug"
          :task-status="task.status"
          @changed="refreshActivity"
        />
        <TaskLinks ref="links" :api="taskApi" @changed="$refs.agent?.refresh()" />
        <!-- Stage 12A: what a Waiting task waits on (what it needs / unlocks is in the sidebar). -->
        <TaskWaitingBox v-if="task.status === 'waiting'" :task="task" :disabled="busy" @save="save" />
        <TaskAgentSection
          ref="agent"
          :key="taskApi"
          :api="taskApi"
          :task-key="task.key"
          :version="task.updatedAt"
          @handed="refreshActivity"
        />
        <TaskComments
          ref="comments"
          :api="taskApi"
          :members="isPersonal ? [] : members"
          :can-manage="isAdmin"
          :personal-owner-id="isPersonal ? task.ownerUserId || '' : ''"
          :mention-note="mentionNote"
          :github-issue="githubIssueRef"
          :github-one-way="Boolean(task.github && task.github.oneWay)"
        />
        <TaskActivity ref="activity" :api="taskApi" :members="members" />
      </div>

      <aside class="space-y-4 text-sm">
        <label class="block space-y-1">
          <span class="text-xs text-muted-foreground">Status</span>
          <select :value="task.status" :class="selectClass" data-testid="task-status" @change="pickStatus($event)">
            <option v-for="option in statuses" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
          <TaskReadinessChip :task="task" />
        </label>
        <TaskWaitingDialog v-model:open="waitingOpen" @confirm="save({ status: 'waiting', ...$event })" />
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
        <label v-if="!isPersonal" class="block space-y-1">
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
        <div v-if="!isPersonal" class="space-y-1" data-testid="task-area">
          <span class="text-xs text-muted-foreground">Area</span>
          <div>
            <TaskAreaMenu :task="task" :areas="areas" :disabled="busy" @save="save($event)" />
          </div>
        </div>
        <!-- Side by side only when both dates fit whole (a date input needs about 9.5rem); else one under the other. -->
        <div class="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2">
          <label class="block min-w-0 space-y-1">
            <span class="text-xs text-muted-foreground">Start</span>
            <input
              type="date"
              :value="task.startDate || ''"
              :max="task.dueDate || undefined"
              :class="selectClass"
              data-testid="task-start-date"
              @change="save({ startDate: $event.target.value || null })"
            />
          </label>
          <label class="block min-w-0 space-y-1">
            <span class="text-xs text-muted-foreground">Due</span>
            <input
              type="date"
              :value="task.dueDate || ''"
              :min="task.startDate || undefined"
              :class="selectClass"
              data-testid="task-due-date"
              @change="save({ dueDate: $event.target.value || null })"
            />
          </label>
        </div>
        <TaskRepeatEditor
          :value="task.recurrence"
          :dated="Boolean(task.dueDate)"
          :select-class="selectClass"
          :disabled="busy"
          @change="save({ recurrence: $event })"
        />
        <TaskReminders :api="taskApi" />
        <div v-if="!isPersonal" class="space-y-1" data-testid="task-labels">
          <span class="text-xs text-muted-foreground">Labels</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <TaskLabelChip
              v-for="label in task.labels"
              :key="label.id"
              :label="label"
              removable
              :disabled="busy"
              @remove="removeLabel(label.id)"
            />
            <TaskLabelPicker
              :labels="labels"
              :selected="task.labels.map((label) => label.id)"
              :api="tasksApi()"
              :disabled="busy"
              testid="task-label-picker"
              @change="(_ids, delta) => saveLabels(delta)"
              @created="onLabelCreated"
            />
          </div>
        </div>
        <!-- Stage 12A: Needs / Unlocks as compact chip rows, like Labels. -->
        <div class="space-y-3" data-testid="task-dependencies">
          <TaskDependencies
            layout="stacked"
            :task="task"
            :api="taskApi"
            :personal="isPersonal"
            :disabled="busy"
            @changed="onDependenciesChanged"
            @open="openDependency"
          />
        </div>
        <div v-if="!isPersonal" class="space-y-1">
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
        <TaskGithubIssue v-if="task.github" :github="task.github" :api="taskApi" @changed="fetchTask()" />
        <TaskGithubCreate
          v-else-if="!isPersonal"
          :project-id="project.id"
          :api="taskApi"
          :disabled="busy"
          @created="fetchTask()"
        />
        <section
          v-if="task.pullRequests?.length"
          class="space-y-1.5 border-t pt-4"
          data-testid="task-pull-requests-section"
        >
          <span class="text-xs text-muted-foreground">Pull requests</span>
          <div><TaskPullRequestButton :pull-requests="task.pullRequests" :short="false" /></div>
        </section>
        <TaskInboxConversation v-if="task.inboxConversationId" :conversation-id="task.inboxConversationId" />
        <p v-if="isPersonal" class="text-xs text-muted-foreground" data-testid="task-personal-note">
          Personal: only you can see this task.
        </p>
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
          <p v-if="deleteTarget?.issue" class="text-sm text-muted-foreground" data-testid="task-delete-github">
            This will close {{ deleteTarget.issue }} on GitHub.
          </p>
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

    <Dialog :open="showMoveToProject" @update:open="!moving && !$event && closeMoveDialogs()">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Move to a project</DialogTitle>
          <DialogDescription>
            {{ moveTarget?.key }} gets the project's next key and its members can open it. Comments, links and activity
            come along; the old key keeps working for you.
          </DialogDescription>
        </DialogHeader>
        <Skeleton v-if="moveProjectsLoading" class="h-9 w-full" />
        <p v-else-if="!personalMoveOptions.length" class="text-sm text-muted-foreground">
          No project with Tasks switched on that you can open.
        </p>
        <select
          v-else
          v-model="moveProjectId"
          :class="selectClass"
          aria-label="Project"
          data-testid="task-move-project-select"
        >
          <option v-for="option in personalMoveOptions" :key="option.id" :value="option.id">
            {{ moveProjectLabel(option) }}
          </option>
        </select>
        <DialogFooter>
          <Button variant="outline" :disabled="moving" @click="closeMoveDialogs">Cancel</Button>
          <Button
            :disabled="moving || busy || resolvingNoProject || !moveProjectId"
            data-testid="task-move-confirm"
            @click="confirmPersonalMove"
          >
            <Icon v-if="moving || resolvingNoProject" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="showMove" @update:open="!moving && !$event && closeMoveDialogs()">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Move {{ moveTarget?.key }}</DialogTitle>
          <DialogDescription>
            It gets the next key where it goes; the old key keeps working for whoever can open it there.
          </DialogDescription>
        </DialogHeader>
        <Skeleton v-if="moveProjectsLoading" class="h-9 w-full" />
        <div
          v-else-if="moveProjectsError"
          class="flex items-center gap-2 text-sm text-destructive"
          data-testid="task-move-projects-error"
        >
          <span>{{ moveProjectsError }}</span>
          <Button variant="outline" size="sm" data-testid="task-move-projects-retry" @click="retryMoveProjects">
            Retry
          </Button>
        </div>
        <p
          v-else-if="!workspaceMoveProjects.length"
          class="text-sm text-muted-foreground"
          data-testid="task-move-no-projects"
        >
          No other project in this workspace has Tasks switched on for you.
        </p>
        <select
          v-if="!moveProjectsLoading"
          :value="moveDestination"
          :class="selectClass"
          :disabled="moving"
          aria-label="Move to"
          data-testid="task-move-destination"
          @change="chooseMoveDestination($event.target.value)"
        >
          <option v-if="!moveDestination" value="" disabled>Choose where to move it</option>
          <option v-for="option in workspaceMoveProjects" :key="option.id" :value="option.id">
            {{ option.name }}
          </option>
          <option v-if="offerNoProject" :value="noProject">No project</option>
          <option :value="personalSpace">Personal tasks</option>
        </select>
        <p
          v-if="moveDestination === personalSpace"
          class="text-sm text-muted-foreground"
          data-testid="task-move-personal-warning"
        >
          Only you will see {{ moveTarget?.key }} afterwards: people in {{ project?.name }} lose access to it. Its
          assignees, other followers, labels, epic, feedback links, mentions and other people's reminders are removed;
          comments stay.
        </p>
        <div v-else-if="moveDestination && !moveProjectsLoading" class="text-sm" data-testid="task-move-preview">
          <div v-if="movePreviewLoading" class="space-y-2">
            <Skeleton class="h-4 w-3/4" />
            <Skeleton class="h-4 w-1/2" />
          </div>
          <div v-else-if="movePreviewError" class="flex items-center gap-2 text-destructive">
            <span>{{ movePreviewError }}</span>
            <Button variant="outline" size="sm" data-testid="task-move-preview-retry" @click="loadMovePreview">
              Retry
            </Button>
          </div>
          <div v-else-if="moveDrops.length" class="space-y-1">
            <p class="text-muted-foreground">Not everything comes along:</p>
            <ul class="list-disc space-y-1 pl-5" data-testid="task-move-drops">
              <li v-for="line in moveDrops" :key="line">{{ line }}</li>
            </ul>
          </div>
          <p v-else class="text-muted-foreground" data-testid="task-move-keeps-all">
            Everything comes along: assignees, followers, labels, comments, links and activity.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" :disabled="moving" @click="closeMoveDialogs">Cancel</Button>
          <Button :disabled="!canConfirmMove" data-testid="task-move-confirm" @click="moveTo(moveDestination)">
            <Icon v-if="moving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            {{ moveDestination === personalSpace ? 'Move to personal' : 'Move' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <TaskQuickCreateDialog
      v-if="project && task"
      v-model:open="showCreate"
      :project-id="project.id"
      :project-name="project.name"
      allow-personal
      :members="isPersonal ? [] : members"
      :epics="epics"
      :labels="isPersonal ? null : labels"
      @created="onCreated"
      @label-created="onLabelCreated"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorCode, apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { describeMoveLosses } from '~/lib/task-move'
import { completionMessage } from '~/lib/task-dependencies'
import { PROJECT_FILTER_NONE } from '~/lib/task-view-config'
import { clearPageCommands, setPageCommands } from '~/lib/command-palette'
import tasksPageMixin from '~/lib/tasks-page-mixin'
import {
  PERSONAL_SPACE,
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
  isTasksViewPath,
  mergeTaskDrafts,
  planFieldSave,
  reconcileDraftField,
  resolvedTaskLocation,
} from '~/lib/tasks-view'
import { parseMentions } from '~/lib/task-mentions'
import {
  hasTaskImages,
  stripUploadPlaceholders,
  imageUploadPlaceholder,
  insertOnOwnLine,
  replacePlaceholder,
  TASK_IMAGE_ACCEPT,
  taskImageProblem,
} from '~/lib/task-images'
import {
  isUnknownSaveOutcome,
  noteServerClock,
  queueTaskSave,
  taskSaveFetchOptions,
  taskSaveQueue,
} from '~/lib/task-save-queue'

const TEXT_FIELDS = ['title', 'description']

/**
 * An image uploaded after the page left its task: its link goes at the end of the stored description, in the task
 * save queue (after the left task's own queued edits).
 */
function appendImageToStoredDescription(taskUrl, markdown, key) {
  // Added by the server to the description as it is then (under the task lock), so no edit made meanwhile is lost.
  queueTaskSave((signal, job) =>
    $fetch(taskUrl, {
      method: 'PATCH',
      body: { appendToDescription: markdown },
      signal,
      ...taskSaveFetchOptions(job),
    })
  ).catch((err) => toast.error(apiErrorMessage(err, `Could not add the image to ${key}`)))
}

// This page's field saves run one PATCH at a time, in the order made, across visits to the page: a save still queued
// when the user leaves and reopens a task reaches the server before the newer one, and before the reopened page (or
// the Tasks page's panel) reads the task (`lib/task-save-queue.ts`). Each queued save has a deadline, so a request
// that never settles fails (and can be retried) instead of blocking later saves and reads.

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * The whole task: the `/tasks/<key>` page (`pages/tasks/[key].vue` wraps it) and, `embedded`, the Tasks page's large
 * modal (#230 Stage B). Everything it reads from the URL comes in as props; it navigates through `go()`.
 */
export default {
  name: 'TaskFullView',
  props: {
    /** The task's key (or id) as in `/tasks/<key>`, in any case. The instance shows only this one (key it by it). */
    taskKey: { type: String, required: true },
    /** `?project=`: the space the key is looked up in (a project id or `personal`); empty for the active workspace. */
    projectRef: { type: String, default: '' },
    /** `?from=`: the Tasks view to go back to. */
    from: { type: String, default: '' },
    /**
     * Shown in the Tasks page's large modal (#230 Stage B) instead of as the page: no page title or palette commands,
     * no back link, and every navigation is asked of the host (`navigate`) instead of made.
     */
    embedded: { type: Boolean, default: false },
  },
  emits: ['navigate'],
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
      // Description images being uploaded (paste, drop or Add image).
      imageUploads: 0,
      imageAccept: TASK_IMAGE_ACCEPT,
      // Bumped by every task read: only the newest read is shown.
      readRequest: 0,
      refreshPending: false,
      showDelete: false,
      showCreate: false,
      // The epic select waits for its save, so the last pick is the one stored.
      epicSaving: false,
      // The task the open delete dialog is about, fixed when it opened.
      deleteTarget: null,
      // Moving between personal tasks and a project: the task the open dialog is about, fixed when it opened.
      moveTarget: null,
      moving: false,
      showMoveToProject: false,
      // A project task's Move dialog: another project of the workspace or `personal`, and what a project move drops.
      showMove: false,
      moveDestination: '',
      movePreview: null,
      movePreviewLoading: false,
      movePreviewError: '',
      movePreviewRequest: 0,
      // Bumped each time the Move dialog opens or closes: answers for an earlier opening are dropped.
      moveOpening: 0,
      moveProjects: [],
      moveProjectsLoading: false,
      moveProjectsError: '',
      moveProjectsRequest: 0,
      moveProjectId: '',
      // No project of the chosen workspace being made (first use) before a personal task moves there.
      resolvingNoProject: false,
      // The caller's workspaces (`{ id, name }`): No project is offered in each, even with Tasks on nowhere there.
      moveWorkspaces: [],
      // The URL named a key the task left behind: the page is going to its current key.
      redirecting: false,
      // Route key this instance was created for (set in created).
      pageKey: '',
      // Bumped when the page switches to another task in place: answers for the old one are dropped.
      taskEpoch: 0,
      // The title and description as typed (saved on blur; see fieldSaves). A left task's queued edits are sent by detachTask.
      draft: { title: '', description: '' },
      // The description editor is open (it is shown read as markdown otherwise, and always while empty).
      editingDescription: false,
      selectClass: SELECT_CLASS,
      statuses: TASK_STATUSES.map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
      waitingOpen: false,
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
    /** `acme/web#12` while the task's issue syncs, for the comment internal toggle's warning. */
    githubIssueRef() {
      const github = this.task?.github
      return github && github.state === 'linked' && github.number ? `${github.repoFullName}#${github.number}` : ''
    },
    /** The stored summary, only while the description shown is the one it was written from (not mid-edit). */
    descriptionSummary() {
      const summary = this.task?.summary
      return summary && this.draft.description === this.task.description ? summary : null
    },
    showDescriptionEditor() {
      return this.editingDescription || !(this.draft.description || '').trim()
    },
    /** The stored description has mentions or images: shown rendered below the editor. */
    descriptionHasMentions() {
      const text = this.task?.description || ''
      return parseMentions(text).length > 0 || hasTaskImages(text)
    },
    /** The page's query (`project`, `from`, ...); in the modal, the same from the props. */
    pageQuery() {
      if (!this.embedded) return this.$route.query
      const query = {}
      if (this.projectRef) query.project = this.projectRef
      if (this.from) query.from = this.from
      return query
    },
    routeKey() {
      return String(this.taskKey || '').toUpperCase()
    },
    /** Back to the view the task was opened from (with its filters), else the board. */
    backTo() {
      const from = this.from
      if (typeof from === 'string' && isTasksViewPath(from)) return from
      return '/tasks'
    },
    mentionNote() {
      return this.isPersonal ? "Personal tasks can't mention people. Move it to a project first." : ''
    },
    personalSpace() {
      return PERSONAL_SPACE
    },
    /** The other projects of this task's workspace it can move to (Tasks on, the caller can open them). */
    workspaceMoveProjects() {
      const here = this.moveProjects.find((option) => option.id === this.task?.projectId)
      if (!here) return []
      return this.moveProjects.filter(
        (option) => option.organizationId === here.organizationId && option.id !== here.id
      )
    },
    /**
     * Where a personal task can go: every project with Tasks on, plus No project of each of the caller's workspaces
     * that has none yet (`none:<workspace id>`, made on first use), also one where Tasks is on nowhere.
     */
    personalMoveOptions() {
      const options = [...this.moveProjects]
      const workspaces = new Map(this.moveProjects.map((option) => [option.organizationId, option.organizationName]))
      for (const workspace of this.moveWorkspaces) {
        if (!workspaces.has(workspace.id)) workspaces.set(workspace.id, workspace.name)
      }
      for (const [organizationId, organizationName] of workspaces) {
        if (this.moveProjects.some((item) => item.isWorkspace && item.organizationId === organizationId)) continue
        options.push({
          id: `${PROJECT_FILTER_NONE}:${organizationId}`,
          name: 'No project',
          organizationId,
          organizationName,
          isWorkspace: true,
        })
      }
      return options
    },
    noProject() {
      return PROJECT_FILTER_NONE
    },
    /** No project is offered before it exists (it is made on first use); once it does, it is one of the projects. */
    offerNoProject() {
      const here = this.moveProjects.find((option) => option.id === this.task?.projectId)
      if (!here || here.isWorkspace) return false
      return !this.moveProjects.some((option) => option.isWorkspace && option.organizationId === here.organizationId)
    },
    /** What the previewed move between projects leaves behind, one sentence each. */
    moveDrops() {
      return this.movePreview ? describeMoveLosses(this.movePreview) : []
    },
    canConfirmMove() {
      if (this.moving || this.busy || this.moveProjectsLoading || !this.moveDestination) return false
      if (this.moveDestination === PERSONAL_SPACE) return true
      return Boolean(this.movePreview) && !this.movePreviewLoading && !this.movePreviewError
    },
    /** Only the creator or a project admin, and never a personal task. */
    canMove() {
      // A task linked to a GitHub issue stays in its project (personal tasks never sync; project moves wait for a
      // later stage).
      if (!this.task || this.isPersonal || this.task.github) return false
      return this.isAdmin || (Boolean(this.me?.id) && this.task.createdByUserId === this.me.id)
    },
    /**
     * The palette's "This page" actions: what this page's own controls do, with the same rules. Its New task
     * (or New personal task, on a personal task) opens this page's quick-create, like N.
     */
    paletteCommands() {
      if (!this.ready || !this.task || this.notFound) return {}
      const actions = []
      const busy = this.busy || this.moving
      if (this.task.status !== 'done') {
        actions.push({
          id: 'task.done',
          title: 'Mark done',
          icon: 'lucide:circle-check',
          keywords: ['complete', 'close', 'status'],
          run: () => this.markDone(),
        })
      }
      const myId = this.me?.id
      // The assignee buttons wait for saves too: a full list sent during one would undo it.
      if (!this.isPersonal && myId && !this.busy) {
        if (this.isAssigned(myId)) {
          actions.push({
            id: 'task.unassign-me',
            title: 'Unassign me',
            icon: 'lucide:user-minus',
            keywords: ['assignee'],
            run: () => this.toggleAssignee(myId),
          })
        } else if (this.members.some((member) => member.userId === myId)) {
          actions.push({
            id: 'task.assign-me',
            title: 'Assign to me',
            icon: 'lucide:user-plus',
            keywords: ['assignee', 'take'],
            run: () => this.toggleAssignee(myId),
          })
        }
      }
      if (this.isPersonal && !busy) {
        actions.push({
          id: 'task.move-to-project',
          title: 'Move to project',
          icon: 'lucide:folder-input',
          opensDialog: true,
          run: () => this.openMoveToProject(),
        })
      }
      if (this.canMove && !busy) {
        actions.push({
          id: 'task.move-to-project',
          title: 'Move to project',
          icon: 'lucide:folder-input',
          opensDialog: true,
          run: () => this.openMove(),
        })
        actions.push({
          id: 'task.move-to-personal',
          title: 'Move to personal',
          icon: 'lucide:user-check',
          opensDialog: true,
          run: () => this.openMove(PERSONAL_SPACE),
        })
      }
      if (!this.busy) {
        actions.push({
          id: 'task.delete',
          title: 'Delete task',
          icon: 'lucide:trash-2',
          opensDialog: true,
          run: () => this.openDelete(),
        })
      }
      const handler = { run: () => (this.showCreate = true), shortcut: ['N'] }
      return { actions, handlers: { [this.isPersonal ? 'tasks.new-personal' : 'tasks.new']: handler } }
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
    paletteCommands: {
      handler(commands) {
        // In the modal the Tasks page keeps its own commands.
        if (!this.embedded) setPageCommands(this, commands)
      },
      immediate: true,
    },
    /**
     * Same key, other `?project=`: the instance is not remounted (it is keyed by the key), so drop the old task and
     * load the one the URL now names.
     */
    projectRef(next, previous) {
      if (next === previous) return
      // On the page: another path is another page (a move, a create or a redirect); this one is on its way out.
      if (!this.embedded && !this.$route.path.startsWith('/tasks/')) return
      if (String(this.taskKey || '') !== this.pageKey) return
      this.detachTask()
      this.task = null
      this.taskId = null
      this.notFound = false
      // A redirect that only changed the project lands here (same path): this load is the one it asked for.
      this.redirecting = false
      this.draft = { title: '', description: '' }
      this.fieldSaves = { title: { sending: null, queued: null }, description: { sending: null, queued: null } }
      this.savesInFlight = 0
      this.refreshPending = false
      this.epicSaving = false
      this.showDelete = false
      this.deleting = false
      this.deleteTarget = null
      this.closeMoveDialogs()
      this.bootstrap()
    },
  },

  created() {
    // The key this instance shows; pages are keyed by path, so it never changes for this instance.
    this.pageKey = String(this.taskKey || '')
    if (!this.embedded) useHead({ title: this.routeKey || 'Task' })
  },

  mounted() {
    document.addEventListener('keydown', this.onKeydown)
  },

  beforeUnmount() {
    document.removeEventListener('keydown', this.onKeydown)
    clearPageCommands(this)
    // Leaving the page: a delete or save still in flight must not toast, navigate or touch state.
    this.detachTask()
  },

  methods: {
    /** Called by the mixin before loading: the task may belong to another project of the workspace. */
    async resolveWantedProjectId() {
      this.notFound = false
      // A link that names the project (e.g. from a feedback post of another workspace) is looked up there:
      // the same key in the active workspace may be another task.
      const project = this.projectRef
      // A lookup for a task the page has since left writes nothing (its bootstrap is stale too).
      const epoch = this.taskEpoch
      try {
        if (typeof project === 'string' && project) {
          // As typed: the server matches keys in any case, and ids are case-sensitive.
          const ref = encodeURIComponent(String(this.taskKey || ''))
          let response
          try {
            response = await $fetch(`/api/tasks/projects/${encodeURIComponent(project)}/${ref}`)
          } catch (err) {
            // Not there (any more): the task may have moved since this link was made. Follow it there.
            const status = apiErrorStatus(err)
            if (epoch !== this.taskEpoch || project === PERSONAL_SPACE || (status !== 404 && status !== 403)) throw err
            const moved = await $fetch(`/api/tasks/resolve/${encodeURIComponent(this.routeKey)}`, {
              query: { project },
            }).catch(() => null)
            if (epoch !== this.taskEpoch || !moved) throw err
            return this.showResolved(moved.data)
          }
          if (epoch !== this.taskEpoch) return null
          this.taskId = response.data.id
          // `?project=personal` names the caller's own personal space.
          return response.data.projectId ?? PERSONAL_SPACE
        }
        const response = await $fetch(`/api/tasks/resolve/${encodeURIComponent(this.routeKey)}`)
        if (epoch !== this.taskEpoch) return null
        return this.showResolved(response.data)
      } catch (err) {
        if (epoch !== this.taskEpoch) return null
        if (apiErrorStatus(err) === 404 || (project && apiErrorStatus(err) === 403)) {
          this.notFound = true
          return null
        }
        throw err
      }
    },

    /**
     * A resolved key (`{ projectId, taskId, key }`). A key the task left behind (it moved) goes to the current
     * key, in the project the server found it in (that key may mean another task in the active workspace).
     */
    async showResolved(found) {
      const location = resolvedTaskLocation({ key: this.routeKey, query: this.pageQuery }, found)
      if (location) {
        this.redirecting = true
        const failure = await this.go(location, { replace: true })
        if (!failure) return null
        // The navigation did not happen: show the task here under the key as typed.
        this.redirecting = false
      }
      this.taskId = found.taskId
      return found.projectId
    },

    async loadTasksData() {
      if (this.notFound || this.redirecting) return
      // Who is looking decides whether "Move to personal" shows; the page works without it.
      const me = this.isPersonal ? Promise.resolve() : this.loadMe().catch(() => {})
      await Promise.all([this.fetchTask(), this.loadMembers(), this.loadEpics(), this.loadLabels(), this.loadAreas()])
      // `?move=` waits for the task and for who is looking (which decides whether Move is offered).
      await me
      this.openMoveFromLink()
    },

    async fetchTask() {
      // A read that overlaps a save may carry older values: drop it and read again once saves settle.
      const version = this.writeVersion
      const request = ++this.readRequest
      const epoch = this.taskEpoch
      try {
        // A save still queued from an earlier visit to the page reaches the server first (see taskSaveQueue).
        await taskSaveQueue.current
        const response = await $fetch(this.tasksApi(`/${this.taskId}`), { onResponse: noteServerClock })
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

    /**
     * `?move=<destination>` (the Tasks page's Move on a project task): opens the Move dialog once the task is shown
     * with that destination (a project id, `none` for No project, `personal`) chosen; `1` chooses nothing.
     */
    openMoveFromLink() {
      if (this.embedded) return
      const wanted = this.$route.query.move
      if (typeof wanted !== 'string' || !wanted || !this.task) return
      const query = { ...this.$route.query }
      delete query.move
      this.$router.replace({ query })
      if (this.canMove) this.openMove(wanted === '1' ? '' : wanted)
      else if (this.isPersonal) this.openMoveToProject(wanted === '1' ? '' : wanted)
    },

    isEditingText() {
      const active = document.activeElement
      return Boolean(active?.closest?.('[data-testid="task-title"], [data-testid="task-description"]'))
    },

    /** Someone changed a task of the project: refetch now, or once typing and saving are over. */
    async onTasksRealtimeChange() {
      // Labels are re-read even while the page loads (loadLabels keeps only its latest answer for this project), so
      // a label deleted meanwhile is never offered.
      if (this.project && !this.isPersonal) {
        this.loadLabels()
        this.loadAreas()
      }
      if (!this.ready || !this.task) return
      // Sections keep their own drafts, so they refresh right away.
      for (const name of ['feedback', 'links', 'comments', 'activity']) this.$refs[name]?.load?.()
      this.$refs.agent?.refresh()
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
      // One PATCH at a time (see taskSaveQueue): the server keeps the last choice and its response is shown last.
      const url = this.tasksApi(`/${this.task.id}`)
      try {
        const response = await queueTaskSave((signal, job) =>
          $fetch(url, { method: 'PATCH', body, signal, ...taskSaveFetchOptions(job) })
        )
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
        // A save that timed out may still have been applied: read the task again once saves settle.
        if (isUnknownSaveOutcome(err)) this.refreshPending = true
        return false
      } finally {
        if (epoch === this.taskEpoch) {
          this.savesInFlight--
          this.writeVersion++
          this.runPendingRefresh()
        }
      }
    },

    onChecklistChanged(summary) {
      this.task = { ...this.task, checklist: summary }
      this.refreshActivity()
    },
    refreshActivity() {
      this.$refs.activity?.load()
      // An assignment or a mention may have made someone (the viewer too) follow the task.
      this.$refs.follow?.load()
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

    /** The status select: Waiting asks why and until when first (Stage 12A). */
    pickStatus(event) {
      const status = event.target.value
      if (status === 'waiting' && this.task.status !== 'waiting') {
        // The select shows the stored status until the dialog is confirmed.
        event.target.value = this.task.status
        this.waitingOpen = true
        return
      }
      if (status === 'done') this.markDone()
      else this.save({ status })
    },

    /** Done, then says what it made ready (Stage 12A). */
    async markDone() {
      const id = this.task?.id
      if (!(await this.save({ status: 'done' }))) return
      if (this.task?.id === id && this.task.status === 'done') toast.success(completionMessage(this.task))
    },

    /** New dependency fields (Stage 12A). */
    onDependenciesChanged(fields) {
      if (!this.task) return
      this.task = { ...this.task, ...fields }
      this.refreshActivity()
    },

    /** A linked task: its own page (in the modal, the host decides). */
    openDependency(ref) {
      const query = ref.projectId ? { from: this.backTo, project: ref.projectId } : { from: this.backTo }
      this.go({ path: `/tasks/${ref.key}`, query })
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
      if (this.task) {
        const url = this.tasksApi(`/${this.task.id}`)
        const key = this.task.key
        for (const field of TEXT_FIELDS) {
          const value = this.fieldSaves[field].queued
          if (value === null) continue
          // Consumed here, once: a second detach (unmount after a switch) never sends it again.
          this.fieldSaves[field] = { ...this.fieldSaves[field], queued: null }
          // Queued now, behind the save still in flight, one PATCH per field (an invalid one never takes a valid one
          // down with it): the shared queue keeps them in order, and a page or panel that reads this task next waits
          // for them all.
          queueTaskSave((signal, job) =>
            $fetch(url, { method: 'PATCH', body: { [field]: value }, signal, ...taskSaveFetchOptions(job) })
          ).catch((err) => {
            toast.error(apiErrorMessage(err, `Could not save ${key}`))
          })
        }
      }
      this.taskEpoch++
      this.editingDescription = false
    },

    async sendField(field, value) {
      const epoch = this.taskEpoch
      await this.patch({ [field]: value }, { [field]: value })
      // The page moved on while this was saving: its newer edit was queued when it left (detachTask).
      if (epoch !== this.taskEpoch) return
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

    editDescription() {
      this.editingDescription = true
      this.$nextTick(() => this.$refs.descriptionEditor?.element?.()?.focus())
    },
    onDescriptionViewClick(event) {
      // Links and images open; a text selection stays a selection.
      if (event.target?.closest?.('a')) return
      if (window.getSelection?.()?.toString()) return
      this.editDescription()
    },
    onDescriptionFocusIn(event) {
      if (event.target?.matches?.('textarea')) this.editingDescription = true
    },
    /** Focus leaving the description (editor and its image button) shows it read again. */
    onDescriptionFocusOut(event) {
      if (event.currentTarget?.contains?.(event.relatedTarget)) return
      this.editingDescription = false
    },

    saveDescription() {
      // Images still uploading are not saved as their placeholders (each puts its link in when it is done).
      this.commitField('description', stripUploadPlaceholders(this.draft.description))
    },

    /**
     * Pasted, dropped or picked images: each is uploaded for this task and its markdown inserted where the caret was
     * (`start`..`end`), each on its own line; the description is then saved like a typed change.
     */
    async onDescriptionImages({ files, start, end }) {
      if (!this.task) return
      const epoch = this.taskEpoch
      const taskUrl = this.tasksApi(`/${this.task.id}`)
      const url = `${taskUrl}/images`
      const key = this.task.key
      const accepted = files.filter((file) => {
        const problem = taskImageProblem(file)
        if (problem) toast.error(`${file.name || 'Image'}: ${problem}`)
        return !problem
      })
      if (!accepted.length) return
      // A placeholder per image goes in at the caret now, so text typed while uploading is never overwritten: each
      // upload then replaces its own placeholder (or, when it fails, removes it).
      const uploads = accepted.map((file) => ({ file, placeholder: imageUploadPlaceholder(file.name) }))
      const text = this.draft.description || ''
      const inserted = insertOnOwnLine(
        text,
        Math.min(start, text.length),
        Math.min(end, text.length),
        uploads.map((upload) => upload.placeholder).join('\n')
      )
      this.draft = { ...this.draft, description: inserted.text }
      this.imageUploads++
      try {
        for (const { file, placeholder } of uploads) {
          let markdown = ''
          try {
            const response = await $fetch(url, {
              method: 'POST',
              body: file,
              headers: { 'content-type': file.type },
              query: { name: file.name || 'image' },
            })
            markdown = response.data.markdown
          } catch (err) {
            toast.error(apiErrorMessage(err, 'Could not upload the image'))
          }
          if (epoch !== this.taskEpoch) {
            // The page left the task while it uploaded: its link still goes into the stored description.
            if (markdown) appendImageToStoredDescription(taskUrl, markdown, key)
            continue
          }
          this.draft = {
            ...this.draft,
            description: replacePlaceholder(this.draft.description || '', placeholder, markdown),
          }
          // Saved now, image by image: leaving before the others are done never loses this one.
          if (markdown) this.saveDescription()
        }
      } finally {
        this.imageUploads--
        if (epoch === this.taskEpoch) this.saveDescription()
      }
    },

    onPickImages(event) {
      const files = [...(event.target.files || [])]
      event.target.value = ''
      if (!files.length) return
      const text = this.draft.description || ''
      const at = this.$refs.descriptionEditor?.selection?.() || { start: text.length, end: text.length }
      this.onDescriptionImages({ files, ...at })
    },

    isAssigned(userId) {
      return (this.task?.assignees || []).some((person) => person.id === userId)
    },

    /** Adds or removes one label against the stored set, so another tab's label change is never undone. */
    saveLabels(delta) {
      const body = {}
      if (delta.add?.length) body.addLabelIds = delta.add
      if (delta.remove?.length) body.removeLabelIds = delta.remove
      if (Object.keys(body).length) this.save(body)
    },

    removeLabel(labelId) {
      this.saveLabels({ remove: [labelId] })
    },

    /** Adds or removes one person against the stored set (like labels), so another tab's change is never undone. */
    toggleAssignee(userId) {
      this.save(this.isAssigned(userId) ? { removeAssigneeIds: [userId] } : { addAssigneeIds: [userId] })
    },

    formatDate(value) {
      return value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''
    },

    openDelete() {
      if (!this.task) return
      // A one-way repository (07C) is not written to: its issue stays open.
      const issue = this.task.github?.oneWay ? null : this.githubIssueRef || null
      this.deleteTarget = { id: this.task.id, key: this.task.key, title: this.task.title, issue }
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
        await this.go(this.backTo, { deleted: true })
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
      // A personal task does not belong to any project.
      if (this.ignoreProjectEvent || this.isPersonal) return
      // This task belongs to the old project: what is in flight for it is no longer this page's.
      this.detachTask()
      this.showDelete = false
      await this.go('/tasks')
    },

    onCreated(task) {
      const query = task.projectId ? { from: this.backTo, project: task.projectId } : { from: this.backTo }
      this.go({ path: `/tasks/${task.key}`, query })
    },

    /**
     * Goes to `location` (the page navigates; in the modal the host decides). `options.replace` replaces the history
     * entry; `options.deleted` says the task was deleted. Answers like `navigateTo`: a failure, or nothing.
     */
    async go(location, options = {}) {
      if (this.embedded) {
        this.$emit('navigate', location, options)
        return null
      }
      return navigateTo(location, options.replace ? { replace: true } : undefined)
    },

    closeMoveDialogs() {
      this.showMoveToProject = false
      this.showMove = false
      this.moving = false
      this.moveTarget = null
      this.movePreview = null
      this.movePreviewLoading = false
      this.movePreviewRequest++
      this.moveOpening++
    },

    /** A personal task's Move dialog, with `destination` (a project id, or `none` for No project) chosen when known. */
    async openMoveToProject(destination = '') {
      if (!this.task) return
      this.moveTarget = { id: this.task.id, key: this.task.key }
      this.showMoveToProject = true
      const opening = ++this.moveOpening
      const [loaded, workspaces] = await Promise.all([
        this.loadMoveProjects(),
        $fetch('/api/organizations/list').catch(() => null),
      ])
      if (opening !== this.moveOpening) return
      this.moveWorkspaces = (workspaces?.data || []).map((item) => ({ id: item.id, name: item.name }))
      if (!this.moveProjectId) this.moveProjectId = this.personalMoveOptions[0]?.id || ''
      if (!loaded || !destination) return
      const options = this.personalMoveOptions
      if (destination === PROJECT_FILTER_NONE) {
        // Only when it is clear which workspace's No project is meant.
        const noProjects = options.filter((option) => option.isWorkspace)
        if (noProjects.length === 1) this.moveProjectId = noProjects[0].id
      } else if (options.some((option) => option.id === destination)) {
        this.moveProjectId = destination
      }
    },

    /** Moves the personal task to the chosen project, making the workspace's No project first when needed. */
    async confirmPersonalMove() {
      let to = this.moveProjectId
      if (!to || this.moving || this.busy || this.resolvingNoProject) return
      const prefix = `${PROJECT_FILTER_NONE}:`
      if (to.startsWith(prefix)) {
        const epoch = this.taskEpoch
        // Cancel (or closing the dialog) while No project is made bumps this: nothing moves then.
        const opening = this.moveOpening
        const current = () => epoch === this.taskEpoch && opening === this.moveOpening && this.showMoveToProject
        this.resolvingNoProject = true
        try {
          const response = await $fetch('/api/tasks/workspace-project', {
            method: 'POST',
            body: { organizationId: to.slice(prefix.length) },
          })
          if (!current()) return
          to = response.data.id
        } catch (err) {
          if (current()) toast.error(apiErrorMessage(err, 'Could not open No project'))
          return
        } finally {
          this.resolvingNoProject = false
        }
      }
      await this.moveTo(to)
    },

    /** Every project with Tasks on the caller can open, across workspaces (the list My tasks uses). */
    async loadMoveProjects() {
      // Only the newest load writes: one from an earlier opening of the dialog must not clear a newer one's state.
      const request = ++this.moveProjectsRequest
      const current = () => request === this.moveProjectsRequest
      this.moveProjectsLoading = true
      this.moveProjectsError = ''
      try {
        // My tasks lists every project with Tasks on that the caller can open, across workspaces.
        const response = await $fetch('/api/tasks/mine', { query: { limit: 1 } })
        if (!current()) return false
        this.moveProjects = response.data.projects || []
        if (!this.moveProjects.some((option) => option.id === this.moveProjectId)) {
          this.moveProjectId = this.moveProjects[0]?.id || ''
        }
        return true
      } catch (err) {
        if (current()) {
          this.moveProjectsError = apiErrorMessage(err, 'Could not load your projects')
          // The personal task's dialog has no error slot of its own.
          if (this.showMoveToProject) toast.error(this.moveProjectsError)
        }
        return false
      } finally {
        if (current()) this.moveProjectsLoading = false
      }
    },

    moveProjectLabel(option) {
      const workspaces = new Set(this.personalMoveOptions.map((item) => item.organizationId))
      return workspaces.size > 1 ? `${option.name} · ${option.organizationName}` : option.name
    },

    /** A project task's Move dialog, with `destination` (a project id or `personal`) chosen, else the first project. */
    async openMove(destination = '') {
      if (!this.task) return
      this.moveTarget = { id: this.task.id, key: this.task.key, projectId: this.task.projectId }
      this.movePreview = null
      this.movePreviewError = ''
      this.moveDestination = destination
      this.showMove = true
      const opening = ++this.moveOpening
      const loaded = await this.loadMoveProjects()
      if (opening !== this.moveOpening) return
      this.pickDefaultMoveDestination(loaded)
    },

    /**
     * After the project list loads: keep a destination already chosen, else the first project of the workspace. Nothing
     * is chosen for the person when the list failed or has no project; Personal stays one explicit pick away.
     */
    pickDefaultMoveDestination(loaded) {
      const chosen = this.moveDestination
      if (chosen === PERSONAL_SPACE) return
      if (chosen === PROJECT_FILTER_NONE) {
        if (loaded) this.chooseNoProject()
        return
      }
      if (chosen && this.workspaceMoveProjects.some((option) => option.id === chosen)) {
        if (!this.movePreview && !this.movePreviewLoading) this.loadMovePreview()
        return
      }
      this.chooseMoveDestination(loaded ? this.workspaceMoveProjects[0]?.id || '' : '')
    },

    async retryMoveProjects() {
      const opening = this.moveOpening
      const loaded = await this.loadMoveProjects()
      if (opening === this.moveOpening && this.showMove) this.pickDefaultMoveDestination(loaded)
    },

    chooseMoveDestination(destination) {
      if (destination === PROJECT_FILTER_NONE) {
        this.chooseNoProject()
        return
      }
      this.moveDestination = destination
      this.movePreview = null
      this.movePreviewError = ''
      this.movePreviewRequest++
      if (destination && destination !== PERSONAL_SPACE) this.loadMovePreview()
    },

    /** No project of the task's workspace, made on first use, then previewed like any project. */
    async chooseNoProject() {
      const here = this.moveProjects.find((option) => option.id === this.task?.projectId)
      if (!here || here.isWorkspace) {
        this.chooseMoveDestination('')
        return
      }
      const opening = this.moveOpening
      this.moveDestination = PROJECT_FILTER_NONE
      this.movePreview = null
      this.movePreviewError = ''
      this.movePreviewLoading = true
      const request = ++this.movePreviewRequest
      try {
        const response = await $fetch('/api/tasks/workspace-project', {
          method: 'POST',
          body: { organizationId: here.organizationId },
        })
        if (opening !== this.moveOpening || request !== this.movePreviewRequest) return
        const created = response.data
        if (!this.moveProjects.some((option) => option.id === created.id)) {
          this.moveProjects = [
            ...this.moveProjects,
            {
              id: created.id,
              name: created.name,
              key: created.key,
              organizationId: here.organizationId,
              organizationName: here.organizationName,
              isWorkspace: true,
            },
          ]
        }
        this.movePreviewLoading = false
        this.chooseMoveDestination(created.id)
      } catch (err) {
        if (opening !== this.moveOpening || request !== this.movePreviewRequest) return
        this.movePreviewLoading = false
        this.movePreviewError = apiErrorMessage(err, 'Could not open No project')
      }
    },

    /** What moving to the chosen project would drop, from the server's own planning (nothing is written). */
    async loadMovePreview() {
      const target = this.moveTarget
      const to = this.moveDestination
      if (!target || !to || to === PERSONAL_SPACE) return
      const request = ++this.movePreviewRequest
      this.movePreviewLoading = true
      this.movePreviewError = ''
      try {
        const response = await $fetch(
          `/api/tasks/projects/${encodeURIComponent(target.projectId)}/${target.id}/transfer`,
          {
            query: { to },
          }
        )
        if (request === this.movePreviewRequest) this.movePreview = response.data
      } catch (err) {
        if (request === this.movePreviewRequest) {
          this.movePreviewError = apiErrorMessage(err, 'Could not check what the move would change')
        }
      } finally {
        if (request === this.movePreviewRequest) this.movePreviewLoading = false
      }
    },

    /** Moves the task (`to`: a project id or `personal`) and opens it under its new key. */
    async moveTo(to) {
      const target = this.moveTarget
      // A save still in flight would land on the old key's URL after the move: wait for it (the button does).
      if (!target || !to || this.moving || this.busy) return
      const epoch = this.taskEpoch
      this.moving = true
      try {
        // A move between projects carries the preview's fingerprint: if it would now drop something else, the server
        // refuses it (409) and the dialog shows the new preview to confirm instead.
        const body =
          to !== PERSONAL_SPACE && this.movePreview ? { to, expectedPlan: this.movePreview.planToken } : { to }
        const response = await $fetch(this.tasksApi(`/${target.id}/transfer`), { method: 'POST', body })
        if (epoch !== this.taskEpoch) return
        const moved = response.data
        toast.success(`Moved to ${moved.key}`)
        // Whatever is still in flight belongs to the task under its old key.
        this.detachTask()
        this.closeMoveDialogs()
        const query = moved.projectId ? { project: moved.projectId, from: this.backTo } : { from: this.backTo }
        await this.go({ path: `/tasks/${moved.key}`, query }, { replace: true })
      } catch (err) {
        if (epoch !== this.taskEpoch) return
        if (apiErrorCode(err) === 'MOVE_PLAN_CHANGED' && this.showMove && this.moveDestination === to) {
          const plan = (err?.data?.data?.error ?? err?.data?.error)?.details?.plan
          this.movePreviewRequest++
          this.movePreviewLoading = false
          this.movePreviewError = ''
          this.movePreview = plan || null
          if (!plan) this.loadMovePreview()
          toast.error('What the move would drop has changed. Check the list again, then move.')
        } else {
          toast.error(apiErrorMessage(err, 'Could not move the task'))
        }
      } finally {
        if (epoch === this.taskEpoch) this.moving = false
      }
    },
  },
}
</script>
