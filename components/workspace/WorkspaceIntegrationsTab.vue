<template>
  <div class="grid gap-6">
    <WorkspaceIntegrations :can-manage="canManage" />
    <template v-if="canManage">
      <WorkspaceConnectedAppsPolicy :organization-slug="organizationSlug" />
      <WorkspaceAgentHandoff :organization-slug="organizationSlug" />
    </template>
  </div>
</template>

<script>
import WorkspaceAgentHandoff from '~/components/workspace/WorkspaceAgentHandoff.vue'
import WorkspaceConnectedAppsPolicy from '~/components/workspace/WorkspaceConnectedAppsPolicy.vue'
import WorkspaceIntegrations from '~/components/workspace/WorkspaceIntegrations.vue'

/**
 * Workspace settings → Integrations: what this installation can do, and (owners/admins) what connected apps may do
 * and where tasks handed to an agent go.
 */
export default {
  name: 'WorkspaceIntegrationsTab',
  components: { WorkspaceAgentHandoff, WorkspaceConnectedAppsPolicy, WorkspaceIntegrations },
  props: {
    canManage: { type: Boolean, default: false },
    organizationSlug: { type: String, required: true },
  },
}
</script>
