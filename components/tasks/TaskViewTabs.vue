<template>
  <div
    class="flex flex-wrap items-center gap-2 border-b pb-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:[scrollbar-width:none] max-sm:[&>*]:shrink-0"
    data-testid="task-view-tabs"
  >
    <div
      role="tablist"
      aria-label="Views"
      class="flex min-w-0 flex-wrap items-center gap-1 max-sm:flex-nowrap max-sm:[&>*]:shrink-0"
    >
      <button
        type="button"
        role="tab"
        :aria-selected="!activeView"
        :class="tabClass(!activeView)"
        data-testid="task-view-tab-default"
        @click="$emit('select', null)"
      >
        {{ defaultLabel }}
      </button>
      <button
        v-for="view in views"
        :key="view.id"
        type="button"
        role="tab"
        :aria-selected="activeView?.id === view.id"
        :class="tabClass(activeView?.id === view.id)"
        :title="view.visibility === 'workspace' ? `Shared with the workspace by ${view.ownerName}` : 'Only you'"
        :data-testid="`task-view-tab-${view.id}`"
        @click="$emit('select', view.id)"
      >
        <Icon v-if="view.visibility === 'workspace'" name="lucide:users" class="h-3.5 w-3.5 shrink-0" />
        <span class="max-w-[180px] truncate">{{ view.name }}</span>
      </button>
    </div>
    <button type="button" :class="tabClass(false)" data-testid="task-view-add" @click="openDialog('create')">
      <Icon name="lucide:plus" class="h-3.5 w-3.5" />
      View
    </button>

    <div class="ml-auto flex flex-wrap items-center gap-2">
      <span
        v-if="changed && activeView && !activeView.canEdit"
        class="text-xs text-muted-foreground"
        data-testid="task-view-readonly"
      >
        Duplicate to save your own
      </span>
      <Button v-if="changed" variant="ghost" size="sm" data-testid="task-view-reset" @click="$emit('reset')">
        Reset
      </Button>
      <Button
        v-if="changed && activeView?.canEdit"
        size="sm"
        :disabled="busy"
        data-testid="task-view-save"
        @click="saveChanges"
      >
        Save view
      </Button>
      <Button
        v-if="activeView && (changed || !activeView.canEdit)"
        variant="outline"
        size="sm"
        data-testid="task-view-duplicate"
        @click="openDialog('duplicate')"
      >
        <Icon name="lucide:copy" class="mr-2 h-4 w-4" />
        Duplicate
      </Button>
      <Button
        v-if="activeView?.canEdit"
        variant="ghost"
        size="icon"
        class="h-8 w-8"
        aria-label="Edit view"
        data-testid="task-view-edit"
        @click="openDialog('edit')"
      >
        <Icon name="lucide:pencil" class="h-4 w-4" />
      </Button>
    </div>

    <Dialog :open="dialog !== null" @update:open="onDialogOpen">
      <DialogContent class="sm:max-w-[440px]">
        <form class="space-y-4" data-testid="task-view-dialog" @submit.prevent="submitDialog">
          <DialogHeader>
            <DialogTitle>{{ dialogTitle }}</DialogTitle>
            <DialogDescription>{{ dialogDescription }}</DialogDescription>
          </DialogHeader>
          <Input
            v-model="name"
            :maxlength="nameMax"
            :disabled="busy"
            placeholder="View name"
            aria-label="View name"
            data-testid="task-view-name"
          />
          <fieldset class="space-y-2 text-sm">
            <legend class="mb-1 text-xs text-muted-foreground">Who sees it</legend>
            <label v-for="option in visibilities" :key="option.value" class="flex items-center gap-2">
              <input
                v-model="visibility"
                type="radio"
                name="task-view-visibility"
                :value="option.value"
                :disabled="busy"
                :data-testid="`task-view-visibility-${option.value}`"
              />
              {{ option.label }}
            </label>
          </fieldset>
          <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
          <DialogFooter class="gap-2 sm:justify-between">
            <div>
              <template v-if="dialog === 'edit'">
                <Button
                  v-if="!confirmDelete"
                  type="button"
                  variant="ghost"
                  class="text-destructive"
                  data-testid="task-view-delete"
                  @click="confirmDelete = true"
                >
                  Delete view
                </Button>
                <Button
                  v-else
                  type="button"
                  variant="destructive"
                  :disabled="busy"
                  data-testid="task-view-delete-confirm"
                  @click="remove"
                >
                  Delete for everyone
                </Button>
              </template>
            </div>
            <Button type="submit" :disabled="busy || !name.trim()" data-testid="task-view-submit">
              {{ dialog === 'edit' ? 'Save' : 'Save view' }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import {
  DEFAULT_VIEW_LABELS,
  TASK_VIEW_NAME_MAX,
  TASK_VIEW_VISIBILITIES,
  TASK_VIEW_VISIBILITY_LABELS,
  viewConfigFromState,
} from '~/lib/task-views'

/**
 * Saved view tabs of a Tasks page: the unsaved default first, then the views, then "+ View". The page owns the
 * state and the URL (`lib/task-views-mixin.ts`); this saves, duplicates, edits and deletes views and tells it.
 */
export default {
  name: 'TaskViewTabs',
  props: {
    scope: { type: String, required: true },
    projectId: { type: String, default: null },
    views: { type: Array, default: () => [] },
    activeView: { type: Object, default: null },
    state: { type: Object, required: true },
    changed: { type: Boolean, default: false },
  },
  emits: ['select', 'reset', 'saved', 'deleted', 'stale'],
  data() {
    return {
      dialog: null,
      // The view the open edit or duplicate dialog is about, fixed when it opened.
      dialogView: null,
      name: '',
      visibility: 'private',
      error: null,
      busy: false,
      confirmDelete: false,
      nameMax: TASK_VIEW_NAME_MAX,
      visibilities: TASK_VIEW_VISIBILITIES.map((value) => ({ value, label: TASK_VIEW_VISIBILITY_LABELS[value] })),
    }
  },
  computed: {
    defaultLabel() {
      return DEFAULT_VIEW_LABELS[this.scope] || 'All tasks'
    },
    dialogTitle() {
      if (this.dialog === 'edit') return 'Edit view'
      return this.dialog === 'duplicate' ? 'Duplicate view' : 'Save view'
    },
    dialogDescription() {
      if (this.dialog === 'edit') return 'Rename it or change who sees it.'
      return 'Saves the current filters and layout as a tab on this page.'
    },
  },
  watch: {
    // Another project or page: a dialog for the old tab set no longer applies.
    projectId() {
      this.dialog = null
    },
  },
  methods: {
    tabClass(active) {
      return [
        'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm transition-colors',
        active
          ? 'bg-secondary font-medium text-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      ]
    },

    openDialog(kind) {
      this.dialog = kind
      this.dialogView = kind === 'create' ? null : this.activeView
      this.error = null
      this.confirmDelete = false
      if (kind === 'edit') {
        this.name = this.dialogView.name
        this.visibility = this.dialogView.visibility
      } else if (kind === 'duplicate') {
        this.name = `Copy of ${this.dialogView.name}`.slice(0, TASK_VIEW_NAME_MAX)
        this.visibility = 'private'
      } else {
        this.name = ''
        this.visibility = 'private'
      }
    },

    onDialogOpen(open) {
      if (!open && !this.busy) this.dialog = null
    },

    config() {
      return viewConfigFromState(this.scope, this.state, this.activeView?.config?.properties || [])
    },

    async submitDialog() {
      if (this.busy || !this.name.trim()) return
      if (this.dialog === 'edit') {
        await this.request(
          `/api/tasks/views/${this.dialogView.id}`,
          'PATCH',
          { name: this.name, visibility: this.visibility },
          { keepQuery: true }
        )
        return
      }
      const body = { scope: this.scope, name: this.name, visibility: this.visibility, config: this.config() }
      if (this.scope === 'project') body.projectId = this.projectId
      await this.request('/api/tasks/views', 'POST', body)
    },

    async saveChanges() {
      if (this.busy || !this.activeView) return
      await this.request(`/api/tasks/views/${this.activeView.id}`, 'PATCH', { config: this.config() })
    },

    async remove() {
      if (this.busy || !this.dialogView) return
      const id = this.dialogView.id
      const projectId = this.projectId
      this.busy = true
      try {
        await $fetch(`/api/tasks/views/${id}`, { method: 'DELETE' })
        if (projectId !== this.projectId) return
        this.dialog = null
        this.$emit('deleted', id)
        toast.success('View deleted')
      } catch (err) {
        this.fail(err, 'Could not delete the view')
      } finally {
        this.busy = false
      }
    },

    /** Sends a create or change; the answer is dropped when the page moved to another tab set meanwhile. */
    async request(url, method, body, savedOptions = {}) {
      const projectId = this.projectId
      // The tab and changes in the URL when this was sent: the page only follows the save if they are unchanged.
      const sentQuery = JSON.stringify(this.$route.query)
      this.busy = true
      this.error = null
      try {
        const response = await $fetch(url, { method, body })
        if (projectId !== this.projectId) return
        this.dialog = null
        this.$emit('saved', response.data, { ...savedOptions, sentQuery })
        toast.success(method === 'POST' ? 'View saved' : 'View updated')
      } catch (err) {
        this.fail(err, 'Could not save the view')
      } finally {
        this.busy = false
      }
    },

    fail(err, fallback) {
      const status = apiErrorStatus(err)
      // Deleted, hidden or no longer ours elsewhere: show the tabs as they are now.
      if (status === 403 || status === 404) {
        this.dialog = null
        toast.error(apiErrorMessage(err, fallback))
        this.$emit('stale')
        return
      }
      if (this.dialog) this.error = apiErrorMessage(err, fallback)
      else toast.error(apiErrorMessage(err, fallback))
    },
  },
}
</script>
