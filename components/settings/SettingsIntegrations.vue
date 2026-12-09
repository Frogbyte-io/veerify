<template>
  <div class="grid gap-6" data-testid="settings-integrations">
    <SettingsConnectChatgpt />
    <SettingsConnectedApps />

    <SettingsSection
      id="connected-accounts"
      title="Connected accounts"
      description="Accounts you sign in with, and that Veerify may use to act as you."
    >
      <div class="p-4">
        <SettingsConnectedAccounts />
      </div>
    </SettingsSection>

    <SettingsSection
      v-if="isWorkspaceAdmin"
      title="For your workspace"
      description="Workspace admins decide where tasks handed to an agent go, and whether connected apps may reply to customers by themselves."
      data-testid="settings-integrations-workspace"
    >
      <SettingsRow
        tag="a"
        href="/workspace?tab=integrations"
        icon="lucide:building-2"
        label="Workspace settings → Integrations"
        description="Agent hand-off webhook and app replies, for the whole workspace or per project"
      />
    </SettingsSection>
  </div>
</template>

<script>
import SettingsConnectChatgpt from '~/components/settings/SettingsConnectChatgpt.vue'
import SettingsConnectedApps from '~/components/settings/SettingsConnectedApps.vue'
import SettingsConnectedAccounts from '~/components/settings/SettingsConnectedAccounts.vue'
import { loadActiveProject } from '~/lib/active-project'

export default {
  name: 'SettingsIntegrations',
  components: { SettingsConnectChatgpt, SettingsConnectedApps, SettingsConnectedAccounts },
  data() {
    return { isWorkspaceAdmin: false }
  },
  async mounted() {
    try {
      const context = await loadActiveProject()
      this.isWorkspaceAdmin = ['owner', 'admin'].includes(context?.organization?.role || '')
    } catch {
      this.isWorkspaceAdmin = false
    }
  },
}
</script>
