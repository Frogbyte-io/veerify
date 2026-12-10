<template>
  <section
    v-if="usable.length"
    :class="trigger ? 'space-y-1.5 border-t pt-4' : 'contents'"
    data-testid="task-github-create"
  >
    <span v-if="trigger" class="text-xs text-muted-foreground">GitHub issue</span>
    <Button
      v-if="trigger"
      variant="outline"
      size="sm"
      class="w-full justify-start"
      :disabled="disabled"
      data-testid="task-github-create-open"
      @click="openDialog"
    >
      <Icon name="lucide:github" class="mr-2 h-4 w-4" />
      Create GitHub issue
    </Button>

    <Dialog :open="showDialog" @update:open="!creating && (showDialog = $event)">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Create a GitHub issue</DialogTitle>
          <DialogDescription>
            The issue gets this task's title, description, type, priority and the assignees who use GitHub. Changes then
            sync both ways.
          </DialogDescription>
        </DialogHeader>
        <label class="block space-y-1 text-sm">
          <span class="text-xs text-muted-foreground">Repository</span>
          <select
            v-model="connectionId"
            class="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            data-testid="task-github-create-repo"
          >
            <option v-for="item in usable" :key="item.id" :value="item.id">{{ item.repoFullName }}</option>
          </select>
        </label>
        <DialogFooter>
          <Button variant="outline" :disabled="creating" @click="showDialog = false">Cancel</Button>
          <Button :disabled="creating || !connectionId" data-testid="task-github-create-confirm" @click="create">
            <Icon v-if="creating" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Create issue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { loadGithubConnections, rememberGithubConnection, usableGithubConnections } from '~/lib/task-github'

/**
 * "Create GitHub issue" on a project task without one (Stage 07B): picks one of the project's connected repositories
 * that can sync (the last one picked in this project first) and asks the server to create and link the issue. Shows
 * nothing when the project has no such repository or GitHub is not set up. Without `trigger` it renders only the dialog,
 * which the parent opens with `openDialog()` (the task panel's ⋯ menu); `available` tells it whether to offer it.
 */
export default {
  name: 'TaskGithubCreate',
  props: {
    projectId: { type: String, required: true },
    /** The task's API base (`/api/tasks/projects/<id>/<taskId>`). */
    api: { type: String, required: true },
    disabled: { type: Boolean, default: false },
    /** Shows the "Create GitHub issue" button; off when the parent opens the dialog itself. */
    trigger: { type: Boolean, default: true },
  },
  emits: ['created', 'available'],
  data() {
    return { connections: [], connectionId: '', showDialog: false, creating: false }
  },
  computed: {
    usable() {
      return usableGithubConnections(this.connections)
    },
  },
  watch: {
    usable: {
      immediate: true,
      handler(value) {
        this.$emit('available', value.length > 0)
      },
    },
    projectId: {
      immediate: true,
      handler() {
        this.load()
      },
    },
  },
  methods: {
    async load() {
      const projectId = this.projectId
      this.connections = []
      const connections = await loadGithubConnections(projectId)
      if (projectId === this.projectId) this.connections = connections
    },
    openDialog() {
      if (!this.usable.length) return
      this.connectionId = rememberGithubConnection(this.projectId, this.usable)
      this.showDialog = true
    },
    async create() {
      this.creating = true
      try {
        const response = await $fetch(`${this.api}/github/issue`, {
          method: 'POST',
          body: { connectionId: this.connectionId },
        })
        rememberGithubConnection(this.projectId, this.usable, this.connectionId)
        toast.success('Creating the GitHub issue')
        this.showDialog = false
        this.$emit('created', response?.data ?? null)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not create the GitHub issue'))
      } finally {
        this.creating = false
      }
    },
  },
}
</script>
