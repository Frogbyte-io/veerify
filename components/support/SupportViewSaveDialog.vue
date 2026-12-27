<template>
  <Dialog :open="open" @update:open="!busy && $emit('update:open', $event)">
    <DialogContent class="sm:max-w-[440px]" data-testid="support-view-dialog">
      <DialogHeader>
        <DialogTitle>{{ view ? view.name : 'Save view' }}</DialogTitle>
        <DialogDescription>A view keeps the list you are looking at and its filters, not the search.</DialogDescription>
      </DialogHeader>

      <div class="space-y-4">
        <div v-if="editable" class="space-y-3">
          <Button
            v-if="changed"
            class="w-full"
            :disabled="busy"
            data-testid="support-view-save-changes"
            @click="saveChanges"
          >
            Save changes to {{ view.name }}
          </Button>
          <label class="block space-y-1">
            <span class="text-xs text-muted-foreground">Name</span>
            <Input v-model="rename" :maxlength="nameMax" :disabled="busy" data-testid="support-view-rename" />
          </label>
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Everyone in this inbox can use it</span>
            <Switch v-model="renameShared" :disabled="busy || !view.isOwner" data-testid="support-view-rename-shared" />
          </label>
          <p v-if="!view.isOwner" class="text-xs text-muted-foreground">
            Only the person who made it can stop sharing.
          </p>
          <div class="flex justify-between gap-2">
            <Button
              variant="ghost"
              class="text-destructive"
              :disabled="busy"
              data-testid="support-view-delete"
              @click="remove"
            >
              {{ confirmDelete ? 'Delete for everyone?' : 'Delete view' }}
            </Button>
            <Button
              variant="outline"
              :disabled="busy || !rename.trim() || !detailsChanged"
              data-testid="support-view-rename-save"
              @click="saveDetails"
            >
              Save name
            </Button>
          </div>
        </div>

        <form
          v-if="!editable || changed"
          class="space-y-3"
          :class="{ 'border-t pt-4': editable }"
          data-testid="support-view-new"
          @submit.prevent="create"
        >
          <p v-if="view" class="text-sm font-medium">Save as a new view</p>
          <Input
            v-model="name"
            :maxlength="nameMax"
            placeholder="View name"
            aria-label="View name"
            :disabled="busy"
            data-testid="support-view-new-name"
          />
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Everyone in this inbox can use it</span>
            <Switch v-model="shared" :disabled="busy" data-testid="support-view-new-shared" />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="busy" @click="$emit('update:open', false)">
              Cancel
            </Button>
            <Button type="submit" :disabled="busy || !name.trim()" data-testid="support-view-new-save">
              <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Save view
            </Button>
          </DialogFooter>
        </form>
        <p v-if="error" class="text-sm text-destructive" data-testid="support-view-error">{{ error }}</p>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { SUPPORT_VIEW_NAME_MAX } from '~/lib/support-saved-views'

/** Saves what the Inbox list shows as a view (#43), or changes, renames, shares or deletes the open saved one. */
export default {
  name: 'SupportViewSaveDialog',
  props: {
    open: { type: Boolean, default: false },
    inboxId: { type: String, default: null },
    /** The open saved view, or null. */
    view: { type: Object, default: null },
    /** What the list shows now, with changes not saved yet. */
    filters: { type: Object, required: true },
    changed: { type: Boolean, default: false },
  },
  emits: ['update:open', 'saved', 'deleted'],
  data() {
    return {
      name: '',
      shared: false,
      rename: '',
      renameShared: false,
      confirmDelete: false,
      busy: false,
      error: '',
      nameMax: SUPPORT_VIEW_NAME_MAX,
    }
  },
  computed: {
    editable() {
      return this.view?.canEdit === true
    },
    detailsChanged() {
      return this.rename.trim() !== this.view?.name || this.renameShared !== this.view?.shared
    },
  },
  watch: {
    open(value) {
      if (!value) return
      this.name = ''
      this.shared = false
      this.error = ''
      this.confirmDelete = false
      this.rename = this.view?.name || ''
      this.renameShared = this.view?.shared === true
    },
  },
  methods: {
    async run(action, fallback) {
      this.busy = true
      this.error = ''
      try {
        await action()
        this.$emit('update:open', false)
      } catch (err) {
        this.error = apiErrorMessage(err, fallback)
      } finally {
        this.busy = false
      }
    },
    patch(body, fallback) {
      return this.run(async () => {
        const response = await $fetch(`/api/support/views/${this.view.id}`, { method: 'PATCH', body })
        this.$emit('saved', response.data.view)
        toast.success('View saved')
      }, fallback)
    },
    saveChanges() {
      return this.patch({ filters: this.filters }, 'Could not save the view')
    },
    saveDetails() {
      return this.patch({ name: this.rename.trim(), shared: this.renameShared }, 'Could not rename the view')
    },
    remove() {
      if (this.view.shared && !this.confirmDelete) {
        this.confirmDelete = true
        return
      }
      const id = this.view.id
      return this.run(async () => {
        await $fetch(`/api/support/views/${id}`, { method: 'DELETE' })
        this.$emit('deleted', id)
        toast.success('View deleted')
      }, 'Could not delete the view')
    },
    create() {
      if (!this.name.trim()) return
      return this.run(async () => {
        const response = await $fetch('/api/support/views', {
          method: 'POST',
          body: { inboxId: this.inboxId, name: this.name.trim(), shared: this.shared, filters: this.filters },
        })
        this.$emit('saved', response.data.view)
        toast.success('View saved')
      }, 'Could not save the view')
    },
  },
}
</script>
