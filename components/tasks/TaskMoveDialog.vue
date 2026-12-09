<template>
  <Dialog :open="tasks.length > 0" @update:open="(value) => !value && !moving && $emit('close')">
    <DialogContent class="sm:max-w-[480px]" data-testid="task-move-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>
          {{ tasks.length === 1 ? 'It gets' : 'Each gets' }} the next key where it goes; the old key keeps working for
          whoever can open it there.
        </DialogDescription>
      </DialogHeader>

      <select
        :value="destination"
        :class="selectClass"
        :disabled="moving"
        aria-label="Move to"
        data-testid="task-move-dialog-destination"
        @change="choose($event.target.value)"
      >
        <option v-if="!destination" value="" disabled>Choose where to move it</option>
        <option v-for="option in destinations" :key="option.id" :value="option.id">{{ option.name }}</option>
        <option :value="personalSpace">Personal tasks</option>
      </select>

      <div class="space-y-2 text-sm" data-testid="task-move-dialog-preview">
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
          <Button variant="outline" size="sm" data-testid="task-move-dialog-retry" @click="loadPreviews">Retry</Button>
        </div>
        <div v-else-if="losses.length" class="space-y-1" data-testid="task-move-dialog-drops">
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
        <p
          v-else-if="destination && split.move.length"
          class="text-muted-foreground"
          data-testid="task-move-dialog-keeps-all"
        >
          Everything comes along: assignees, followers, labels, comments, links and activity.
        </p>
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
import { apiErrorCode, apiErrorMessage } from '~/lib/api-error'
import { combinedMoveLosses, mapLimited, splitMove } from '~/lib/task-move'
import { PROJECT_FILTER_NONE } from '~/lib/task-view-config'
import { PERSONAL_SPACE } from '~/lib/tasks'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * Moves one or several tasks of the Tasks page to another project of the workspace (No project included, made on
 * first use) or to personal tasks, showing first what each move between projects drops (`GET …/transfer?to=`). Each
 * move sends that preview's `expectedPlan`; one whose losses changed meanwhile is refused (409) and the dialog shows
 * the new preview to confirm again. Bound to the workspace it opened in: a workspace switch closes it.
 */
export default {
  name: 'TaskMoveDialog',
  props: {
    /** The tasks to move (`{ id, key, projectId }`); empty closes the dialog. */
    tasks: { type: Array, default: () => [] },
    /** Projects of the workspace a task can move to (`{ id, name }`); `none` is No project before it exists. */
    destinations: { type: Array, default: () => [] },
    /** The workspace the page shows (No project is made there). */
    organizationId: { type: String, default: '' },
    /** The destination chosen when it opens (from the action sheet), else the first one. */
    initial: { type: String, default: '' },
  },
  emits: ['close', 'moved'],
  data() {
    return {
      destination: '',
      openedFor: '',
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
    split() {
      return splitMove(this.tasks, this.destination, PERSONAL_SPACE)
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
      else if (!next.length) this.request++
    },
    organizationId(value) {
      // Another workspace: nothing here applies any more.
      if (this.tasks.length && this.openedFor && value !== this.openedFor && !this.moving) this.$emit('close')
    },
  },
  mounted() {
    if (this.tasks.length) this.open()
  },
  methods: {
    open() {
      this.openedFor = this.organizationId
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

    async choose(destination) {
      const request = ++this.request
      this.previews = {}
      this.previewError = ''
      this.previewLoading = false
      if (destination !== PROJECT_FILTER_NONE) {
        this.destination = destination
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
        if (request !== this.request) return
        this.destination = response.data.id
        this.resolving = false
        this.loadPreviews()
      } catch (err) {
        if (request !== this.request) return
        this.resolving = false
        this.previewError = apiErrorMessage(err, 'Could not open No project')
      }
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
        if (request === this.request)
          this.previewError = apiErrorMessage(err, 'Could not check what the move would change')
      } finally {
        if (request === this.request) this.previewLoading = false
      }
    },

    /** Moves each task in turn; stops at a changed plan so the person can check the new preview. */
    async confirm() {
      if (!this.canConfirm) return
      if (this.organizationId !== this.openedFor) {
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
      try {
        for (const task of tasks) {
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
              const fresh = (err?.data?.data?.error ?? err?.data?.error)?.details?.plan
              changed = task
              if (fresh) this.previews = { ...this.previews, [task.id]: fresh }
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
        this.$emit('moved', moved)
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
