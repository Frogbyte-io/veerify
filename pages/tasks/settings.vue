<template>
  <PageContainer width="narrow" data-testid="tasks-settings-page">
    <PageHeader
      title="Tasks settings"
      description="Task keys, Done retention, labels, areas, the task library, GitHub and the weekly meeting"
      back-to="/tasks"
      back-label="Back to tasks"
    />

    <div v-if="isLoading" class="space-y-4">
      <Skeleton class="h-40 w-full" />
    </div>

    <TaskProjectGate
      v-else-if="gate || error || !settings"
      :state="gate"
      :error="error"
      :is-admin="isAdmin"
      @retry="bootstrap()"
    />

    <SettingsTabs
      v-else
      :tabs="shownTabs"
      default-tab="general"
      test-id-prefix="tasks-settings"
      :aliases="{ repos: 'github' }"
    >
      <template #default="{ active, warm }">
        <div v-if="warm.includes('general')" v-show="active === 'general'" class="space-y-6">
          <SettingsSection title="General" description="Task keys and how long Done tasks stay on the board." padded>
            <form class="space-y-6" @submit.prevent="save">
              <p
                v-if="!isAdmin"
                class="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground"
                data-testid="tasks-settings-readonly"
              >
                Only project admins can change task settings.
              </p>

              <div class="space-y-1">
                <Label for="tasks-settings-key">Task key</Label>
                <Input
                  id="tasks-settings-key"
                  :model-value="form.key"
                  class="max-w-[200px] font-mono uppercase"
                  maxlength="10"
                  :readonly="!isAdmin || saving"
                  data-testid="tasks-settings-key"
                  @update:model-value="form.key = String($event).toUpperCase()"
                />
                <p class="text-xs text-muted-foreground">
                  Tasks are numbered {{ form.key || 'KEY' }}-1, {{ form.key || 'KEY' }}-2, … Two to ten letters or
                  digits, starting with a letter, unique in the workspace. Changing it renames every task's key; old
                  links stop working.
                </p>
                <p v-if="form.key && !keyValid" class="text-xs text-destructive">
                  Use 2 to 10 capital letters or digits, starting with a letter.
                </p>
              </div>

              <div class="space-y-1">
                <Label for="tasks-settings-retention">Keep Done tasks on the board for</Label>
                <div class="flex items-center gap-2">
                  <Input
                    id="tasks-settings-retention"
                    v-model.number="form.doneRetentionDays"
                    type="number"
                    min="1"
                    max="365"
                    class="max-w-[120px]"
                    :readonly="!isAdmin || saving"
                    data-testid="tasks-settings-retention"
                  />
                  <span class="text-sm text-muted-foreground">days</span>
                </div>
                <p class="text-xs text-muted-foreground">The List view always shows every Done task.</p>
                <p v-if="!retentionValid" class="text-xs text-destructive">Pick a number of days from 1 to 365.</p>
              </div>

              <div v-if="isAdmin" class="flex justify-end">
                <Button type="submit" :disabled="!canSave" data-testid="tasks-settings-save">
                  <Icon v-if="saving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                  Save
                </Button>
              </div>
            </form>
          </SettingsSection>
        </div>
        <TaskLabelsSettings
          v-if="warm.includes('labels')"
          v-show="active === 'labels'"
          ref="labels"
          :project-id="project.id"
          :is-admin="isAdmin"
        />
        <TaskAreasSettings
          v-if="warm.includes('areas')"
          v-show="active === 'areas'"
          ref="areas"
          :project-id="project.id"
          :is-admin="isAdmin"
        />
        <TaskLibrarySettings
          v-if="warm.includes('library')"
          v-show="active === 'library'"
          :organization-id="project.organizationId || ''"
          :project-id="project.id"
        />
        <div v-if="warm.includes('github')" v-show="active === 'github'" class="space-y-6">
          <TaskGithubStatus :project-id="project.id" />
          <TaskGithubRepos :project-id="project.id" />
        </div>
        <TaskMeetingSettings
          v-if="warm.includes('meeting')"
          v-show="active === 'meeting'"
          :project-id="project.id"
          :is-admin="isAdmin"
        />
      </template>
    </SettingsTabs>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import tasksPageMixin from '~/lib/tasks-page-mixin'
import { TASK_KEY_PATTERN } from '~/lib/tasks'

export default {
  name: 'TasksSettingsPage',
  mixins: [tasksPageMixin],

  data() {
    return {
      bootstrapOnProjectQuery: true,
      settings: null,
      form: { key: '', doneRetentionDays: 14 },
      saving: false,
      tabs: [
        { id: 'general', label: 'General', icon: 'lucide:settings' },
        { id: 'labels', label: 'Labels', icon: 'lucide:tags' },
        { id: 'areas', label: 'Areas', icon: 'lucide:layout-grid' },
        { id: 'library', label: 'Library', icon: 'lucide:library' },
        { id: 'github', label: 'GitHub', icon: 'lucide:github' },
        { id: 'meeting', label: 'Meeting', icon: 'lucide:users' },
      ],
    }
  },

  computed: {
    /** No project (Stage 11) cannot be connected to GitHub: its tasks move to a project first. */
    shownTabs() {
      return this.project?.isWorkspace ? this.tabs.filter((tab) => tab.id !== 'github') : this.tabs
    },
    keyValid() {
      return TASK_KEY_PATTERN.test(this.form.key)
    },
    retentionValid() {
      const days = this.form.doneRetentionDays
      return Number.isInteger(days) && days >= 1 && days <= 365
    },
    changed() {
      if (!this.settings) return false
      return this.form.key !== this.settings.key || this.form.doneRetentionDays !== this.settings.doneRetentionDays
    },
    canSave() {
      return this.isAdmin && this.changed && this.keyValid && this.retentionValid && !this.saving
    },
  },

  created() {
    useHead({ title: 'Tasks settings' })
  },

  methods: {
    async loadTasksData() {
      // A response for a project the page has since left must not fill the new project's form.
      const run = this.bootstrapRun
      const response = await $fetch(this.tasksApi('/settings'))
      if (run === this.bootstrapRun) this.apply(response.data)
    },

    /** Labels made from a picker or changed in another tab show up in the Labels tab (areas likewise). */
    onTasksRealtimeChange() {
      this.$refs.labels?.load({ quiet: true })
      this.$refs.areas?.load({ quiet: true })
    },

    apply(settings) {
      this.settings = settings
      this.form = { key: settings.key, doneRetentionDays: settings.doneRetentionDays }
    },

    async save() {
      if (!this.canSave) return
      this.saving = true
      const body = {}
      if (this.form.key !== this.settings.key) body.key = this.form.key
      if (this.form.doneRetentionDays !== this.settings.doneRetentionDays) {
        body.doneRetentionDays = this.form.doneRetentionDays
      }
      // Applies only while the page still shows the load it was made from (a project switch reloads).
      const run = this.bootstrapRun
      try {
        const response = await $fetch(this.tasksApi('/settings'), { method: 'PUT', body })
        if (run === this.bootstrapRun) this.apply(response.data)
        toast.success('Task settings saved')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save task settings'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
