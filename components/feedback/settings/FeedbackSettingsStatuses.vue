<template>
  <div class="space-y-6">
    <SettingsSection title="Feedback Statuses" :description="statusCardDescription">
      <template #actions>
        <Button size="sm" @click="openCreateDialog">
          <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
          Add Status
        </Button>
      </template>
      <!-- Loading -->
      <div v-if="isLoading" class="divide-y">
        <div v-for="n in 4" :key="n" class="flex items-center gap-3 px-4 py-3">
          <Skeleton class="h-3 w-3 rounded-full" />
          <Skeleton class="h-4 w-40" />
        </div>
      </div>

      <!-- Error -->
      <div v-else-if="error" class="px-4 py-6 text-center">
        <p class="text-sm text-destructive mb-2">{{ error }}</p>
        <Button variant="outline" size="sm" @click="refreshResource">
          <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
          Retry
        </Button>
      </div>

      <!-- System defaults notice (no custom statuses yet) -->
      <div v-else-if="isUsingDefaults">
        <div class="bg-muted/50 px-4 py-2.5 text-[13px] text-muted-foreground">
          <Icon name="lucide:info" class="w-4 h-4 inline mr-1.5 align-text-bottom" />
          Using the default starting workflow. Add a custom status to replace it with your own workflow.
        </div>
        <div class="divide-y border-t">
          <div v-for="status in localStatuses" :key="status.value" class="flex items-center gap-3 px-4 py-3">
            <span class="w-3 h-3 rounded-full flex-shrink-0" :style="{ backgroundColor: status.color || '#6b7280' }" />
            <div class="flex-1">
              <p class="font-medium text-sm">{{ status.name }}</p>
              <p v-if="status.description" class="text-xs text-muted-foreground">{{ status.description }}</p>
            </div>
            <Badge v-if="status.isPublic === false" variant="warning">Private</Badge>
            <Badge variant="muted">System</Badge>
            <Button
              variant="ghost"
              size="sm"
              :disabled="isReordering || savingVisibility === status.value"
              :data-testid="`status-visibility-${status.value}`"
              :aria-pressed="status.isPublic !== false"
              :aria-label="`Show ${status.name} publicly`"
              :title="status.isPublic === false ? 'Private: click to show publicly' : 'Public: click to make private'"
              @click="toggleVisibility(status)"
            >
              <Icon :name="status.isPublic === false ? 'lucide:eye-off' : 'lucide:eye'" class="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      <!-- Empty -->
      <div v-else-if="localStatuses.length === 0" class="px-4 py-8 text-center">
        <Icon name="lucide:circle-dot" class="w-8 h-8 mx-auto text-muted-foreground mb-3" />
        <p class="text-sm text-muted-foreground mb-3">No statuses yet</p>
        <Button size="sm" @click="openCreateDialog">Add First Status</Button>
      </div>

      <!-- Custom Status List -->
      <div v-else class="divide-y">
        <p class="px-4 py-2 text-xs text-muted-foreground">Drag statuses to reorder how they appear in dropdowns.</p>
        <div
          v-for="status in localStatuses"
          :key="status.id"
          class="flex items-center justify-between gap-3 px-4 py-2 transition-colors"
          :class="{
            'bg-primary/5 shadow-[inset_2px_0_0_var(--primary)]':
              dragOverStatusId === status.id && draggedStatusId !== status.id,
          }"
          @dragover.prevent="onDragOver(status.id)"
          @dragenter.prevent="onDragOver(status.id)"
          @dragleave="onDragLeave(status.id)"
          @drop.prevent="onDrop(status.id)"
        >
          <div class="flex items-center gap-3">
            <button
              type="button"
              :data-testid="`product-status-drag-handle-${status.id}`"
              class="inline-flex h-8 w-8 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent disabled:cursor-not-allowed"
              :aria-label="`Drag to reorder ${status.name}`"
              :disabled="isReordering"
              draggable="true"
              @dragstart="onDragStart(status.id, $event)"
              @dragend="onDragEnd"
            >
              <Icon name="lucide:grip-vertical" class="w-4 h-4" />
            </button>
            <span class="w-3 h-3 rounded-full flex-shrink-0" :style="{ backgroundColor: status.color || '#6b7280' }" />
            <div>
              <div class="flex items-center gap-2">
                <p class="font-medium text-sm">{{ status.name }}</p>
                <Badge v-if="status.isDefault" variant="muted">Default</Badge>
                <Badge v-if="status.isPublic === false" variant="warning">Private</Badge>
                <code class="text-xs text-muted-foreground bg-muted px-1 py-0.5 rounded">{{ status.value }}</code>
              </div>
              <p v-if="status.description" class="text-xs text-muted-foreground">{{ status.description }}</p>
            </div>
          </div>
          <div class="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              :disabled="isReordering || savingVisibility === status.value"
              :data-testid="`status-visibility-${status.value}`"
              :aria-pressed="status.isPublic !== false"
              :aria-label="`Show ${status.name} publicly`"
              :title="status.isPublic === false ? 'Private: click to show publicly' : 'Public: click to make private'"
              @click="toggleVisibility(status)"
            >
              <Icon :name="status.isPublic === false ? 'lucide:eye-off' : 'lucide:eye'" class="w-4 h-4" />
            </Button>
            <Button variant="ghost" size="sm" :disabled="isReordering" @click="openEditDialog(status)">
              <Icon name="lucide:pencil" class="w-4 h-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              :disabled="isReordering || status.isDefault"
              @click="openDeleteDialog(status)"
            >
              <Icon name="lucide:trash-2" class="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>
    </SettingsSection>

    <p class="text-[13px] text-muted-foreground" data-testid="status-visibility-note">
      Posts in a private status stay off the public board, roadmap and changelog, and subscribers are not told when a
      post moves to one. Your team still sees them.
      <template v-if="openIsPrivate"
        >New posts start as Open, which is private: they appear publicly once you move them to a public
        status.</template
      >
    </p>

    <!-- Create/Edit Status Dialog -->
    <Dialog :open="showStatusDialog" @update:open="showStatusDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>{{ editingStatus ? 'Edit Status' : 'New Status' }}</DialogTitle>
          <DialogDescription>
            {{ editingStatus ? 'Update the status details.' : 'Create a new feedback workflow status.' }}
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-4 py-4">
          <div class="space-y-2">
            <Label for="status-name">Name</Label>
            <Input id="status-name" v-model="statusForm.name" placeholder="e.g. Under Review" />
          </div>
          <div class="space-y-2">
            <Label for="status-color">Color</Label>
            <div class="flex items-center gap-2">
              <input
                type="color"
                :value="statusForm.color || '#6b7280'"
                class="w-8 h-8 rounded border cursor-pointer"
                @input="statusForm.color = $event.target.value"
              />
              <Input id="status-color" v-model="statusForm.color" placeholder="#6b7280" class="flex-1" />
            </div>
          </div>
          <div class="space-y-2">
            <Label for="status-desc">Description (optional)</Label>
            <Input id="status-desc" v-model="statusForm.description" placeholder="A brief description" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showStatusDialog = false">Cancel</Button>
          <Button :disabled="isSavingStatus || !statusForm.name.trim()" @click="saveStatus">
            <Icon v-if="isSavingStatus" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            {{ editingStatus ? 'Save' : 'Create' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Delete Status Dialog -->
    <Dialog :open="showDeleteDialog" @update:open="showDeleteDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete Status</DialogTitle>
          <DialogDescription>Are you sure you want to delete "{{ deletingStatus?.name }}"?</DialogDescription>
        </DialogHeader>
        <div v-if="deletingStatus" class="py-4">
          <p class="text-sm text-muted-foreground mb-3">If feedback items use this status, select a replacement:</p>
          <div class="space-y-2">
            <Label for="replacement-status">Replacement Status</Label>
            <select
              id="replacement-status"
              v-model="replacementValue"
              class="flex h-8 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <option value="">None (keep existing status value)</option>
              <option
                v-for="status in localStatuses.filter((item) => item.id !== deletingStatus?.id)"
                :key="status.id || status.value"
                :value="status.value"
              >
                {{ status.name }}
              </option>
            </select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showDeleteDialog = false">Cancel</Button>
          <Button variant="destructive" :disabled="isDeletingStatus" @click="deleteStatus">
            <Icon v-if="isDeletingStatus" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

function sortStatuses(statuses) {
  return [...statuses].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    }
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  })
}

export default {
  name: 'FeedbackSettingsStatuses',
  props: {
    project: {
      type: Object,
      required: true,
    },
    resourceState: {
      type: Object,
      required: true,
    },
    ensureLoaded: {
      type: Function,
      default: null,
    },
    refresh: {
      type: Function,
      default: null,
    },
  },
  emits: ['statuses-updated', 'feedback-default-status-replaced'],
  data() {
    return {
      localStatuses: [],
      showStatusDialog: false,
      showDeleteDialog: false,
      editingStatus: null,
      deletingStatus: null,
      replacementValue: '',
      isSavingStatus: false,
      isDeletingStatus: false,
      isReordering: false,
      savingVisibility: '',
      draggedStatusId: null,
      dragOverStatusId: null,
      statusForm: {
        name: '',
        color: '#6b7280',
        description: '',
      },
    }
  },
  computed: {
    statusCardDescription() {
      if (this.isUsingDefaults) {
        return 'Review the default starting workflow for feedback items. Add a custom status to start customizing it.'
      }

      if (this.localStatuses.length <= 1) {
        return 'Customize the workflow statuses available for feedback items. Add another status to enable reordering.'
      }

      return 'Customize the workflow statuses available for feedback items. Drag to reorder.'
    },
    isLoading() {
      return ['idle', 'loading'].includes(this.resourceState?.status) && this.localStatuses.length === 0
    },
    error() {
      if (this.localStatuses.length > 0) return null
      if (this.resourceState?.status !== 'error') return null
      return this.resourceState?.error || 'Failed to load statuses'
    },
    openIsPrivate() {
      return this.localStatuses.some((status) => status.value === 'open' && status.isPublic === false)
    },
    isUsingDefaults() {
      return this.localStatuses.length > 0 && this.localStatuses[0].id === null
    },
  },
  watch: {
    'resourceState.data': {
      handler(statuses) {
        this.localStatuses = sortStatuses(Array.isArray(statuses) ? statuses.map((status) => ({ ...status })) : [])
      },
      immediate: true,
      deep: true,
    },
  },
  methods: {
    refreshResource() {
      if (!this.refresh) return
      this.refresh().catch(() => {})
    },
    emitStatuses(statuses) {
      const nextStatuses = sortStatuses(statuses.map((status) => ({ ...status })))
      this.localStatuses = nextStatuses
      this.$emit('statuses-updated', nextStatuses)
    },
    async refreshAndEmitStatuses() {
      if (!this.refresh) return
      const latestStatuses = await this.refresh()
      this.emitStatuses(Array.isArray(latestStatuses) ? latestStatuses : [])
    },
    async toggleVisibility(status) {
      if (this.savingVisibility) return
      const isPublic = status.isPublic === false
      this.savingVisibility = status.value
      try {
        const response = await $fetch(`/api/projects/${this.project.slug}/statuses/visibility`, {
          method: 'PUT',
          body: { value: status.value, isPublic },
        })
        this.emitStatuses(response?.data || [])
        toast.success(isPublic ? `${status.name} is now public` : `${status.name} is now private`)
      } catch (err) {
        console.error('Error changing status visibility:', err)
        toast.error(err?.data?.error?.message || 'Failed to change who sees this status')
      } finally {
        this.savingVisibility = ''
      }
    },

    openCreateDialog() {
      this.editingStatus = null
      this.statusForm = { name: '', color: '#6b7280', description: '' }
      this.showStatusDialog = true
    },

    openEditDialog(status) {
      this.editingStatus = status
      this.statusForm = {
        name: status.name,
        color: status.color || '#6b7280',
        description: status.description || '',
      }
      this.showStatusDialog = true
    },

    openDeleteDialog(status) {
      this.deletingStatus = status
      this.replacementValue = ''
      this.showDeleteDialog = true
    },

    onDragStart(statusId, event) {
      if (this.isReordering) {
        event.preventDefault()
        return
      }
      this.draggedStatusId = statusId
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', statusId)
      }
    },

    onDragOver(statusId) {
      if (!this.draggedStatusId || this.draggedStatusId === statusId) return
      this.dragOverStatusId = statusId
    },

    onDragLeave(statusId) {
      if (this.dragOverStatusId === statusId) {
        this.dragOverStatusId = null
      }
    },

    onDragEnd() {
      this.draggedStatusId = null
      this.dragOverStatusId = null
    },

    async onDrop(targetStatusId) {
      if (!this.draggedStatusId || this.draggedStatusId === targetStatusId || this.isReordering) {
        this.onDragEnd()
        return
      }

      const fromIndex = this.localStatuses.findIndex((status) => status.id === this.draggedStatusId)
      const toIndex = this.localStatuses.findIndex((status) => status.id === targetStatusId)

      if (fromIndex < 0 || toIndex < 0) {
        this.onDragEnd()
        return
      }

      const previousOrder = this.localStatuses.map((status) => ({ ...status }))
      const reordered = [...this.localStatuses]
      const [moved] = reordered.splice(fromIndex, 1)
      reordered.splice(toIndex, 0, moved)
      this.localStatuses = reordered
      this.onDragEnd()
      await this.persistOrder(previousOrder)
    },

    async persistOrder(previousOrder) {
      this.isReordering = true
      const reorderedStatuses = this.localStatuses.map((status, sortOrder) => ({
        ...status,
        sortOrder,
      }))
      this.localStatuses = reorderedStatuses

      try {
        await Promise.all(
          reorderedStatuses.map((status) =>
            $fetch(`/api/projects/${this.project.slug}/statuses/${status.id}`, {
              method: 'PUT',
              body: { sortOrder: status.sortOrder },
            })
          )
        )
        this.emitStatuses(reorderedStatuses)
        toast.success('Status order saved')
      } catch (err) {
        console.error('Error saving status order:', err)
        this.localStatuses = previousOrder
        toast.error(err?.data?.error?.message || 'Failed to save status order')
      } finally {
        this.isReordering = false
      }
    },

    async saveStatus() {
      if (!this.statusForm.name.trim()) return
      this.isSavingStatus = true

      try {
        const body = {
          name: this.statusForm.name.trim(),
          color: this.statusForm.color || null,
          description: this.statusForm.description || null,
        }

        if (this.editingStatus) {
          const response = await $fetch(`/api/projects/${this.project.slug}/statuses/${this.editingStatus.id}`, {
            method: 'PUT',
            body,
          })
          const savedStatus = response?.data || null
          const nextStatuses = this.localStatuses.map((status) =>
            status.id === savedStatus?.id ? savedStatus : status
          )
          this.emitStatuses(nextStatuses.filter(Boolean))
          toast.success('Status updated')
        } else {
          await $fetch(`/api/projects/${this.project.slug}/statuses`, {
            method: 'POST',
            body,
          })
          await this.refreshAndEmitStatuses()
          toast.success('Status created')
        }

        this.showStatusDialog = false
      } catch (err) {
        console.error('Error saving status:', err)
        toast.error(err?.data?.error?.message || 'Failed to save status')
      } finally {
        this.isSavingStatus = false
      }
    },

    async deleteStatus() {
      if (!this.deletingStatus) return
      this.isDeletingStatus = true

      try {
        const deletedStatusValue = this.deletingStatus.value
        await $fetch(`/api/projects/${this.project.slug}/statuses/${this.deletingStatus.id}`, {
          method: 'DELETE',
          body: {
            replacementValue: this.replacementValue || null,
          },
        })

        if (this.replacementValue) {
          this.$emit('feedback-default-status-replaced', {
            fromValue: deletedStatusValue,
            toValue: this.replacementValue,
          })
        }

        await this.refreshAndEmitStatuses()
        toast.success('Status deleted')
        this.showDeleteDialog = false
      } catch (err) {
        console.error('Error deleting status:', err)
        toast.error(err?.data?.error?.message || 'Failed to delete status')
      } finally {
        this.isDeletingStatus = false
      }
    },
  },
}
</script>
