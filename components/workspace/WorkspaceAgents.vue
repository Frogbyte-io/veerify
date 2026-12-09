<template>
  <div class="grid gap-6">
    <WorkspaceConnectedAppsPolicy :organization-slug="organizationSlug" />
    <WorkspaceAgentHandoff :organization-slug="organizationSlug" />
  </div>
</template>

<script>
import WorkspaceAgentHandoff from '~/components/workspace/WorkspaceAgentHandoff.vue'
import WorkspaceConnectedAppsPolicy from '~/components/workspace/WorkspaceConnectedAppsPolicy.vue'

export default {
  name: 'WorkspaceAgents',
  components: { WorkspaceAgentHandoff, WorkspaceConnectedAppsPolicy },
  props: {
    organizationSlug: { type: String, required: true },
  },
}
</script>
