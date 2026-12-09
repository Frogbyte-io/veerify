<template>
  <Dialog :open="tasks.length > 0" @update:open="(value) => !value && !moving && $emit('close')">
    <DialogContent class="flex max-h-[90dvh] flex-col sm:max-w-[480px]" data-testid="task-move-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>
          {{ tasks.length === 1 ? 'It gets' : 'Each gets' }} the next key where it goes; the old key keeps working for
          whoever can open it there.
        </DialogDescription>
      </DialogHeader>

      <select
        :value="choice"
        :class="selectClass"
        :disabled="moving"
        aria-label="Move to"
        data-testid="task-move-dialog-destination"
        @change="choose($event.target.value)"
      >
        <option v-if="!choice" value="" disabled>Choose where to move it</option>
        <option v-for="option in shownDestinations" :key="option.id" :value="option.id">{{ option.name }}</option>
        <option :value="personalSpace">Personal tasks</option>
      </select>

      <div
        class="min-h-0 flex-1 space-y-2 overflow-y-auto text-sm"
        aria-live="polite"
        data-testid="task-move-dialog-preview"
      >
        <p v-if="split.skip.length" class="text-muted-foreground" data-testid="task-move-dialog-skipped">
          {{ split.skip.map((task) => task.key).join(', ') }} {{ split.skip.length === 1 ? 'is' : 'are' }} there
          already.
        </p>
        <p
          v-if="destination === personalSpace && split.move.length"
          class="text-muted-foreground"
          data-testid="task-move-dialog-personal-warning"
        >
          Only you will see {{ split.move.length === 1 ? 'it' : 'them' }} afterwards: people in
          {{ split.move.length === 1 ? 'its project' : 'their projects' }} lose access. Assignees, other followers,
          labels, epics, feedback links, mentions and other people's reminders are removed; comments stay.
        </p>
        <div v-else-if="resolving || previewLoading" class="space-y-2">
          <Skeleton class="h-4 w-3/4" />
          <Skeleton class="h-4 w-1/2" />
        </div>
        <div v-else-if="previewError" class="flex items-center gap-2 text-destructive">
          <span>{{ previewError }}</span>
          <Button variant="outline" size="sm" data-testid="task-move-dialog-retry" @click="retry">Retry</Button>
        </div>
        <template v-else-if="destination && split.move.length">
          <p v-if="personalMoving.length" class="text-muted-foreground" data-testid="task-move-dialog-personal-note">
            {{ personalMoving.map((task) => task.key).join(', ') }}
            {{ personalMoving.length === 1 ? 'is a personal task' : 'are personal tasks' }}: afterwards everyone who can
            open {{ destinationName }} sees {{ personalMoving.length === 1 ? 'it' : 'them' }}.
            <template v-if="personalMoving.some((task) => task.inboxConversationId)">
              A link to an Inbox conversation stays only when the conversation belongs to {{ destinationName }}.
            </template>
          </p>
          <div v-if="losses.length" class="space-y-1" data-testid="task-move-dialog-drops">
            <p class="text-muted-foreground">Not everything comes along:</p>
            <ul class="list-disc space-y-1 pl-5">
              <template v-for="entry in losses" :key="entry.key">
                <li v-for="line in entry.lines" :key="`${entry.key}:${line}`">
                  <span v-if="tasks.length > 1" class="font-mono text-xs">{{ entry.key }}</span>
                  {{ line }}
                </li>
              </template>
            </ul>
          </div>
          <p v-else-if="!personalMoving.length" class="text-muted-foreground" data-testid="task-move-dialog-keeps-all">
            Everything comes along: assignees, followers, labels, comments, links and activity.
          </p>
        </template>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="moving" @click="$emit('close')">Cancel</Button>
        <Button :disabled="!canConfirm" data-testid="task-move-dialog-confirm" @click="confirm">
          <Icon v-if="moving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          {{ confirmLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorCode, apiErrorDetails, apiErrorMessage } from '~/lib/api-error'
import { combinedMoveLosses, mapLimited, splitMove } from '~/lib/task-move'
import { PROJECT_FILTER_NONE } from '~/lib/task-view-config'
import { PERSONAL_SPACE } from '~/lib/tasks'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * Moves one or several tasks of the Tasks page to another project of the workspace (No project included, made on
 * first use) or to personal tasks, showing first what each move between projects drops (`GET …/transfer?to=`). Each
 * move sends that preview's `expectedPlan`; one whose losses changed meanwhile is refused (409) and the dialog shows
 * the new preview to confirm again. Bound to the workspace it opened in: a workspace switch closes it, and a batch
 * under way stops before its next move.
 */
export default {
  name: 'TaskMoveDialog',
  props: {
    /** The tasks to move (`{ id, key, projectId, inboxConversationId? }`); empty closes the dialog. */
    tasks: { type: Array, default: () => [] },
    /** Projects of the workspace a task can move to (`{ id, name }`); `none` is No project before it exists. */
    destinations: { type: Array, default: () => [] },
    /** The workspace the page shows (No project is made there). */
    organizationId: { type: String, default: '' },
    /** The destination chosen when it opens (from the action sheet), else the first one. */
    initial: { type: String, default: '' },
    /** Moves as soon as the page announces a workspace switch (before its workspace id changes). */
    switchGeneration: { type: Number, default: 0 },
  },
  emits: ['close', 'moved'],
  data() {
    return {
      /** What the select shows (`none` stays chosen while No project is made). */
      choice: '',
      /** Where the tasks go: a project id or `personal` ('' until known). */
      destination: '',
      /** No project, once made for this opening: `{ id, name }`. */
      madeNoProject: null,
      openedFor: '',
      openedGeneration: 0,
      resolving: false,
      previews: {},
      previewLoading: false,
      previewError: '',
      request: 0,
      moving: false,
      selectClass: SELECT_CLASS,
      personalSpace: PERSONAL_SPACE,
    }
  },
  computed: {
    title() {
      return this.tasks.length === 1 ? `Move ${this.tasks[0].key}` : `Move ${this.tasks.length} tasks`
    },
    /** The destinations, with No project under its own id once made (the page's list catches up later). */
    shownDestinations() {
      if (!this.madeNoProject) return this.destinations
      return this.destinations.map((option) =>
        option.id === PROJECT_FILTER_NONE ? { ...option, id: this.madeNoProject.id } : option
      )
    },
    destinationName() {
      return this.shownDestinations.find((option) => option.id === this.destination)?.name || 'the project'
    },
    split() {
      return splitMove(this.tasks, this.destination, PERSONAL_SPACE)
    },
    personalMoving() {
      return this.destination && this.destination !== PERSONAL_SPACE
        ? this.split.move.filter((task) => task.projectId === null)
        : []
    },
    losses() {
      return combinedMoveLosses(this.split.preview.map((task) => ({ key: task.key, plan: this.previews[task.id] })))
    },
    canConfirm() {
      return (
        Boolean(this.destination) &&
        this.split.move.length > 0 &&
        !this.moving &&
        !this.resolving &&
        !this.previewLoading &&
        !this.previewError
      )
    },
    confirmLabel() {
      if (this.destination === PERSONAL_SPACE) return 'Move to personal'
      return this.split.move.length > 1 ? `Move ${this.split.move.length}` : 'Move'
    },
  },
  watch: {
    tasks(next, previous) {
      if (next.length && !(previous && previous.length)) this.open()
      else if (!next.length) this.reset()
    },
    switchGeneration() {
      if (this.tasks.length && !this.moving) this.$emit('close')
    },
    organizationId(value) {
      // Another workspace: nothing here applies any more (a batch under way stops before its next move).
      if (this.tasks.length && this.openedFor && value !== this.openedFor && !this.moving) this.$emit('close')
    },
  },
  mounted() {
    if (this.tasks.length) this.open()
  },
  methods: {
    reset() {
      this.request++
      this.resolving = false
      this.previewLoading = false
      this.madeNoProject = null
    },
    open() {
      this.reset()
      this.openedFor = this.organizationId
      this.openedGeneration = this.switchGeneration
      this.previews = {}
      this.previewError = ''
      this.moving = false
      const offered = (id) => id === PERSONAL_SPACE || this.destinations.some((option) => option.id === id)
      // Never No project by default: choosing it makes it (on first use), which only an explicit pick should do.
      const first = this.destinations.find(
        (option) => option.id !== PROJECT_FILTER_NONE && splitMove(this.tasks, option.id, PERSONAL_SPACE).move.length
      )
      this.choose(this.initial && offered(this.initial) ? this.initial : first?.id || '')
    },

    stillHere() {
      return (
        this.tasks.length > 0 &&
        this.organizationId === this.openedFor &&
        this.switchGeneration === this.openedGeneration
      )
    },

    async choose(choice) {
      const request = ++this.request
      this.choice = choice
      this.previews = {}
      this.previewError = ''
      this.previewLoading = false
      this.resolving = false
      if (choice !== PROJECT_FILTER_NONE) {
        this.destination = choice
        this.loadPreviews()
        return
      }
      // No project of the workspace, made on first use, then previewed like any project.
      this.destination = ''
      this.resolving = true
      try {
        const response = await $fetch('/api/tasks/workspace-project', {
          method: 'POST',
          body: { organizationId: this.openedFor },
        })
        if (request !== this.request || !this.stillHere()) return
        this.madeNoProject = { id: response.data.id, name: response.data.name }
        this.choice = response.data.id
        this.destination = response.data.id
        this.resolving = false
        this.loadPreviews()
      } catch (err) {
        if (request !== this.request) return
        this.resolving = false
        this.previewError = apiErrorMessage(err, 'Could not open No project')
      }
    },

    /** Retry repeats what failed: making No project, or the previews. */
    retry() {
      if (!this.destination) this.choose(this.choice)
      else this.loadPreviews()
    },

    /** What each move between projects would drop, from the server's own planning (nothing is written). */
    async loadPreviews() {
      const destination = this.destination
      const tasks = this.split.preview
      if (!destination || !tasks.length) return
      const request = ++this.request
      this.previewLoading = true
      this.previewError = ''
      try {
        const plans = await mapLimited(tasks, 4, (task) =>
          $fetch(`/api/tasks/projects/${encodeURIComponent(task.projectId)}/${task.id}/transfer`, {
            query: { to: destination },
          }).then((response) => [task.id, response.data])
        )
        if (request !== this.request) return
        this.previews = Object.fromEntries(plans)
      } catch (err) {
        if (request === this.request) {
          this.previewError = apiErrorMessage(err, 'Could not check what the move would change')
        }
      } finally {
        if (request === this.request) this.previewLoading = false
      }
    },

    /** Moves each task in turn; stops at a changed plan (or a workspace switch) so nothing unconfirmed happens. */
    async confirm() {
      if (!this.canConfirm) return
      if (!this.stillHere()) {
        toast.error('The workspace changed. Move the tasks again.')
        this.$emit('close')
        return
      }
      const destination = this.destination
      const tasks = [...this.split.move]
      this.moving = true
      const moved = []
      let failed = 0
      let changed = null
      let interrupted = false
      try {
        for (const task of tasks) {
          // The page switched (or started switching) workspace meanwhile: the rest of the batch is not sent.
          if (!this.stillHere()) {
            interrupted = true
            break
          }
          const space = task.projectId ?? PERSONAL_SPACE
          const plan = this.previews[task.id]
          const body =
            destination !== PERSONAL_SPACE && plan && task.projectId
              ? { to: destination, expectedPlan: plan.planToken }
              : { to: destination }
          try {
            const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(space)}/${task.id}/transfer`, {
              method: 'POST',
              body,
            })
            moved.push({ from: task, to: response.data })
          } catch (err) {
            if (apiErrorCode(err) === 'MOVE_PLAN_CHANGED') {
              changed = task
              const fresh = apiErrorDetails(err)?.plan
              this.previews = fresh
                ? { ...this.previews, [task.id]: fresh }
                : Object.fromEntries(Object.entries(this.previews).filter(([id]) => id !== task.id))
              break
            }
            failed++
            toast.error(`${task.key}: ${apiErrorMessage(err, 'Could not move the task')}`)
          }
        }
      } finally {
        this.moving = false
      }
      if (moved.length) {
        toast.success(moved.length === 1 ? `Moved to ${moved[0].to.key}` : `Moved ${moved.length} tasks`)
        // Only a page still showing the workspace the moves were made in takes their results.
        if (this.stillHere()) this.$emit('moved', moved)
      }
      if (interrupted) {
        toast.error('The workspace changed: the other tasks were not moved.')
        this.$emit('close')
        return
      }
      if (changed) {
        toast.error(`What moving ${changed.key} would drop has changed. Check the list again, then move.`)
        if (!this.previews[changed.id]) this.loadPreviews()
        return
      }
      if (!failed) this.$emit('close')
    },
  },
}
</script>
