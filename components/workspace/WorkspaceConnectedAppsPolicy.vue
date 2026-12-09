<template>
  <SettingsSection
    data-testid="connected-apps-policy"
    title="Connected apps"
    description="Apps people connect to Veerify (for example a ChatGPT dot) act with that person's permissions and only where they allowed it. Here you decide whether they may send Inbox replies to customers. Suggested replies (internal notes) are always allowed."
  >
    <div v-if="isLoading" class="space-y-2 px-4 py-3" data-testid="connected-apps-policy-loading">
      <Skeleton class="h-4 w-56" />
      <Skeleton class="h-4 w-40" />
    </div>

    <div v-else-if="error" class="px-4 py-6 text-center" data-testid="connected-apps-policy-error">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else class="divide-y">
      <SettingsRow
        icon="lucide:send"
        label="Apps may send Inbox replies"
        description="Workspace default. Replies show as sent by the app on behalf of the person who connected it."
      >
        <Switch
          :model-value="policy.allowInboxSend"
          aria-label="Apps may send Inbox replies"
          data-testid="connected-apps-policy-send"
          :disabled="isSaving"
          @update:model-value="save({ allowInboxSend: $event === true })"
        />
      </SettingsRow>
      <SettingsRow
        v-for="project in policy.projects"
        :key="project.id"
        icon="lucide:folder"
        :label="project.name"
        :description="projectDescription(project)"
        :data-testid="`connected-apps-policy-project-${project.id}`"
      >
        <select
          class="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
          :aria-label="`Inbox replies by apps in ${project.name}`"
          :value="project.allowInboxSend === null ? 'inherit' : project.allowInboxSend ? 'on' : 'off'"
          :disabled="isSaving"
          @change="saveProject(project.id, $event.target.value)"
        >
          <option value="inherit">Workspace default</option>
          <option value="on">Allowed</option>
          <option value="off">Off</option>
        </select>
      </SettingsRow>
    </div>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

export default {
  name: 'WorkspaceConnectedAppsPolicy',
  props: {
    organizationSlug: { type: String, required: true },
  },
  data() {
    return { policy: null, isLoading: true, error: null, isSaving: false }
  },
  computed: {
    endpoint() {
      return `/api/orgs/${encodeURIComponent(this.organizationSlug)}/connected-apps-policy`
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.endpoint)
        this.policy = response.data
      } catch (err) {
        this.error = apiErrorMessage(err, 'Failed to load the connected apps policy')
      } finally {
        this.isLoading = false
      }
    },
    projectDescription(project) {
      if (project.allowInboxSend === null) {
        return this.policy.allowInboxSend ? 'Follows the workspace: allowed' : 'Follows the workspace: off'
      }
      return project.allowInboxSend ? 'Allowed in this project' : 'Off in this project'
    },
    saveProject(projectId, value) {
      const mapped = value === 'inherit' ? null : value === 'on'
      this.save({ projects: { [projectId]: mapped } })
    },
    async save(patch) {
      this.isSaving = true
      try {
        const response = await $fetch(this.endpoint, { method: 'PUT', body: patch })
        this.policy = response.data
        toast.success('Saved')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save'))
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
