<template>
  <SettingsSection
    data-testid="workspace-task-planning"
    title="Tasks planning"
    description="Planning tools on the Tasks page. Switching one off hides it for everyone in this workspace; nothing is deleted, and the API keeps working."
  >
    <div class="divide-y">
      <SettingsRow
        icon="lucide:arrow-down-wide-narrow"
        label="Sort in rounds"
        description="The Sort button and the board banner for new tasks without a priority or an owner."
      >
        <Switch
          :model-value="tools.sort"
          aria-label="Sort in rounds"
          data-testid="workspace-task-planning-sort"
          :disabled="!canEdit || saving"
          @update:model-value="save('tasksSortEnabled', $event === true)"
        />
      </SettingsRow>
      <SettingsRow
        icon="lucide:users"
        label="Weekly meeting"
        description="The meeting card and the Meeting button, with the meeting history."
      >
        <Switch
          :model-value="tools.meeting"
          aria-label="Weekly meeting"
          data-testid="workspace-task-planning-meeting"
          :disabled="!canEdit || saving"
          @update:model-value="save('tasksMeetingEnabled', $event === true)"
        />
      </SettingsRow>
    </div>
    <template v-if="!canEdit" #footer>
      <p class="mr-auto flex items-center gap-1.5 text-[13px] text-muted-foreground">
        <Icon name="lucide:lock" class="h-3.5 w-3.5" />
        Only workspace owners and admins can change this.
      </p>
    </template>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { taskPlanningTools } from '~/lib/task-planning-tools'

/**
 * Workspace settings → General → Tasks planning (Stage 12H): switches that hide Sort in rounds and the weekly meeting
 * on the Tasks page (`organization.settings.tasksSortEnabled` / `tasksMeetingEnabled`, on by default). Owners and
 * admins change them through `PUT /api/orgs/{slug}`.
 */
export default {
  name: 'WorkspaceTaskPlanning',
  props: {
    /** Workspace details from `/api/orgs/[slug]` (with `settings` and `currentUserRole`). */
    organization: { type: Object, required: true },
  },
  emits: ['updated'],
  data() {
    return { saving: false, overrides: {} }
  },
  computed: {
    canEdit() {
      return ['owner', 'admin'].includes(this.organization?.currentUserRole || '')
    },
    tools() {
      return taskPlanningTools({ ...(this.organization?.settings || {}), ...this.overrides })
    },
  },
  watch: {
    organization() {
      this.overrides = {}
    },
  },
  methods: {
    async save(key, value) {
      if (!this.canEdit || this.saving) return
      const previous = this.overrides
      this.overrides = { ...this.overrides, [key]: value }
      this.saving = true
      try {
        const response = await $fetch(`/api/orgs/${this.organization.slug}`, {
          method: 'PUT',
          body: { settings: { [key]: value } },
        })
        this.$emit('updated', response.data)
        toast.success('Saved')
      } catch (err) {
        this.overrides = previous
        toast.error(apiErrorMessage(err, 'Could not save the setting'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
