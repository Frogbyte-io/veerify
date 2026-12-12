<template>
  <div class="space-y-6">
    <SettingsSection
      title="Danger Zone"
      description="Irreversible and destructive actions for this project."
      tone="danger"
    >
      <SettingsRow label="Delete this project" stack>
        <template #description>
          Permanently delete "{{ project.name }}" with all its products and the data of every tool, including tools that
          are switched off. This cannot be undone.
        </template>
        <Button variant="destructive" @click="showDeleteDialog = true"> Delete Project </Button>
      </SettingsRow>
    </SettingsSection>

    <!-- Delete Confirmation Dialog -->
    <Dialog :open="showDeleteDialog" @update:open="showDeleteDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Delete Project</DialogTitle>
          <DialogDescription>
            This will permanently delete <span class="font-semibold">{{ project.name }}</span> and all associated data:
            its products and the data of every tool (feedback, Inbox conversations, tasks, monitors, subscribers and the
            rest), including tools that are switched off.
          </DialogDescription>
        </DialogHeader>
        <div class="py-4 space-y-3">
          <p class="text-sm text-muted-foreground">
            Type <span class="font-mono font-semibold text-foreground">{{ project.name }}</span> to confirm:
          </p>
          <Input v-model="deleteConfirmation" :placeholder="project.name" />
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showDeleteDialog = false">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="deleteConfirmation !== project.name || isDeleting"
            @click="deleteProject"
          >
            <Icon v-if="isDeleting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Delete Permanently
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

export default {
  name: 'ProjectSettingsDanger',
  props: {
    project: {
      type: Object,
      required: true,
    },
  },
  emits: ['deleted'],
  data() {
    return {
      showDeleteDialog: false,
      deleteConfirmation: '',
      isDeleting: false,
    }
  },
  methods: {
    async deleteProject() {
      if (this.deleteConfirmation !== this.project.name) return
      this.isDeleting = true

      try {
        await $fetch(`/api/projects/${this.project.slug}`, {
          method: 'DELETE',
        })

        toast.success('Project deleted')
        this.$emit('deleted')
      } catch (err) {
        console.error('Error deleting project:', err)
        toast.error(err?.data?.error?.message || 'Failed to delete project')
      } finally {
        this.isDeleting = false
      }
    },
  },
}
</script>
