<template>
  <Dialog :open="open" @update:open="!busy && $emit('update:open', $event)">
    <DialogContent class="sm:max-w-[440px]" data-testid="task-view-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>{{ description }}</DialogDescription>
      </DialogHeader>

      <div class="space-y-4">
        <div v-if="builtin" class="flex flex-col gap-2">
          <Button v-if="changed" :disabled="busy" data-testid="task-view-save-mine" @click="saveBuiltin('me')">
            Save {{ builtin.name }} for me
          </Button>
          <Button
            v-if="builtin.canEditDefault && changed && !isProjectIdFilter(state.project)"
            variant="outline"
            :disabled="busy"
            data-testid="task-view-save-default"
            @click="saveBuiltin('workspace')"
          >
            Save as the workspace default
          </Button>
          <Button
            v-if="builtin.customized"
            variant="ghost"
            :disabled="busy"
            data-testid="task-view-reset-mine"
            @click="resetBuiltin('me')"
          >
            Reset to the workspace default
          </Button>
          <Button
            v-if="builtin.canEditDefault && builtin.workspaceCustomized"
            variant="ghost"
            :disabled="busy"
            data-testid="task-view-reset-default"
            @click="resetBuiltin('workspace')"
          >
            Reset the workspace default
          </Button>
        </div>

        <div v-else-if="view && view.canEdit" class="space-y-3">
          <Button
            v-if="changed"
            class="w-full"
            :disabled="busy"
            data-testid="task-view-save-changes"
            @click="saveChanges"
          >
            Save changes to {{ view.name }}
          </Button>
          <label class="block space-y-1">
            <span class="text-xs text-muted-foreground">Name</span>
            <Input v-model="rename" :maxlength="nameMax" :disabled="busy" data-testid="task-view-rename" />
          </label>
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Everyone in the workspace can use it</span>
            <Switch v-model="renameShared" :disabled="busy" data-testid="task-view-rename-shared" />
          </label>
          <div class="flex justify-between gap-2">
            <Button
              variant="ghost"
              class="text-destructive"
              :disabled="busy"
              data-testid="task-view-delete"
              @click="remove"
            >
              Delete view
            </Button>
            <Button
              variant="outline"
              :disabled="busy || !rename.trim() || !detailsChanged"
              data-testid="task-view-rename-save"
              @click="saveDetails"
            >
              Save name
            </Button>
          </div>
        </div>

        <form class="space-y-3 border-t pt-4" data-testid="task-view-new" @submit.prevent="create">
          <p class="text-sm font-medium">Save as a new view</p>
          <Input
            v-model="name"
            :maxlength="nameMax"
            placeholder="View name"
            :disabled="busy"
            data-testid="task-view-new-name"
          />
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Everyone in the workspace can use it</span>
            <Switch v-model="shared" :disabled="busy" data-testid="task-view-new-shared" />
          </label>
          <p v-if="error" class="text-sm text-destructive" data-testid="task-view-error">{{ error }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="busy" @click="$emit('update:open', false)">
              Cancel
            </Button>
            <Button type="submit" :disabled="busy || !name.trim()" data-testid="task-view-new-save">
              <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Save view
            </Button>
          </DialogFooter>
        </form>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { isProjectIdFilter, TASK_VIEW_NAME_MAX, viewConfigFromState } from '~/lib/task-view-config'

/**
 * Saving the Tasks page's view. On a built-in view (My tasks, All tasks): save it for oneself, save it as the
 * workspace default (workspace owners/admins), or reset either. On a saved view its owner (or a workspace admin, if
 * shared) saves changes, renames, re-shares or deletes it. Any view can be saved as a new one.
 */
export default {
  name: 'TaskViewSaveDialog',
  props: {
    open: { type: Boolean, default: false },
    /** The open built-in view, or null. */
    builtin: { type: Object, default: null },
    /** The open saved view, or null. */
    view: { type: Object, default: null },
    /** The page's current state (with its unsaved changes). */
    state: { type: Object, required: true },
    changed: { type: Boolean, default: false },
    /** The workspace the page shows: views are written there even if another tab switched workspace. */
    organizationId: { type: String, default: '' },
    /** Bumped by the page when it starts switching workspace: answers of earlier writes are dropped. */
    workspaceGeneration: { type: Number, default: 0 },
  },
  emits: ['update:open', 'builtin-saved', 'saved', 'deleted'],
  data() {
    return {
      openedFor: '',
      name: '',
      shared: false,
      rename: '',
      renameShared: false,
      busy: false,
      error: '',
      nameMax: TASK_VIEW_NAME_MAX,
    }
  },
  computed: {
    title() {
      if (this.builtin) return this.builtin.name
      if (this.view) return this.view.name
      return 'Save view'
    },
    description() {
      if (this.builtin) {
        return this.builtin.canEditDefault
          ? 'Change it for yourself, or for everyone who has not changed it themselves.'
          : 'Change it for yourself; workspace admins set the default everyone starts from.'
      }
      return 'Views keep filters, layout and sort.'
    },
    detailsChanged() {
      if (!this.view) return false
      return this.rename.trim() !== this.view.name || this.renameShared !== (this.view.visibility === 'workspace')
    },
  },
  watch: {
    // The page moved to another workspace: this dialog's views belong to the old one.
    organizationId(next, previous) {
      if (this.open && previous && next !== previous) this.$emit('update:open', false)
    },
    open(value) {
      if (!value) return
      this.openedFor = this.organizationId
      this.name = ''
      this.shared = false
      this.error = ''
      this.rename = this.view?.name || ''
      this.renameShared = this.view?.visibility === 'workspace'
    },
  },
  methods: {
    // A workspace default cannot be filtered to one project (the server refuses it).
    isProjectIdFilter(value) {
      return isProjectIdFilter(value)
    },
    config() {
      return viewConfigFromState(this.state)
    },
    /**
     * Whether the page still shows the workspace a write was made in, and has not started switching since (the
     * generation moves first, before the new workspace's views or list arrive): else its answer must not touch it.
     */
    stillShows(request) {
      if (request.generation !== this.workspaceGeneration) return false
      return !request.workspace || !this.organizationId || this.organizationId === request.workspace
    },
    /** Emits a write's answer only to a page still showing the workspace it was made in. */
    emitFor(request, ...args) {
      if (this.stillShows(request)) this.$emit(...args)
    },
    async run(action, fallback) {
      this.busy = true
      this.error = ''
      const request = { workspace: this.openedFor || this.organizationId, generation: this.workspaceGeneration }
      try {
        await action(request)
        this.$emit('update:open', false)
      } catch (err) {
        this.error = apiErrorMessage(err, fallback)
      } finally {
        this.busy = false
      }
    },
    // The workspace the dialog was opened for: its writes never follow a later switch.
    workspaceField() {
      const organizationId = this.openedFor || this.organizationId
      return organizationId ? { organizationId } : {}
    },
    saveBuiltin(target) {
      return this.run(async (request) => {
        const response = await $fetch(`/api/tasks/views/builtin/${this.builtin.key}`, {
          method: 'PUT',
          body: { config: this.config(), target, ...this.workspaceField() },
        })
        this.emitFor(request, 'builtin-saved', response.data)
        toast.success(target === 'workspace' ? 'Saved as the workspace default' : 'Saved for you')
      }, 'Could not save the view')
    },
    resetBuiltin(target) {
      return this.run(async (request) => {
        const response = await $fetch(`/api/tasks/views/builtin/${this.builtin.key}`, {
          method: 'DELETE',
          query: { target, ...this.workspaceField() },
        })
        this.emitFor(request, 'builtin-saved', response.data)
      }, 'Could not reset the view')
    },
    saveChanges() {
      return this.run(async (request) => {
        const response = await $fetch(`/api/tasks/views/${this.view.id}`, {
          method: 'PATCH',
          body: { config: this.config() },
        })
        this.emitFor(request, 'saved', response.data)
        toast.success('View saved')
      }, 'Could not save the view')
    },
    saveDetails() {
      return this.run(async (request) => {
        const response = await $fetch(`/api/tasks/views/${this.view.id}`, {
          method: 'PATCH',
          body: { name: this.rename.trim(), visibility: this.renameShared ? 'workspace' : 'private' },
        })
        this.emitFor(request, 'saved', response.data, { open: false })
      }, 'Could not rename the view')
    },
    remove() {
      return this.run(async (request) => {
        await $fetch(`/api/tasks/views/${this.view.id}`, { method: 'DELETE' })
        this.emitFor(request, 'deleted', this.view.id)
      }, 'Could not delete the view')
    },
    create() {
      if (!this.name.trim()) return
      return this.run(async (request) => {
        const response = await $fetch('/api/tasks/views', {
          method: 'POST',
          body: {
            name: this.name.trim(),
            visibility: this.shared ? 'workspace' : 'private',
            config: this.config(),
            ...this.workspaceField(),
          },
        })
        this.emitFor(request, 'saved', response.data)
        toast.success('View saved')
      }, 'Could not save the view')
    },
  },
}
</script>
