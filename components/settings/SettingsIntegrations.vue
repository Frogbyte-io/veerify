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
        tag="NuxtLink"
        to="/workspace?tab=integrations"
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
    // The role in the active workspace: from the active project, else (no project the user can open) from the
    // workspace membership itself.
    const admin = (role) => ['owner', 'admin'].includes(role || '')
    let context = null
    try {
      context = await loadActiveProject()
    } catch {
      context = null
    }
    if (context) {
      this.isWorkspaceAdmin = admin(context.organization?.role)
      return
    }
    try {
      const member = await $fetch('/api/auth/organization/get-active-member')
      this.isWorkspaceAdmin = admin(member?.role)
    } catch {
      // No active workspace membership: not an admin here.
    }
  },
}
</script>
