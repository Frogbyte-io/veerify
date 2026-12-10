<template>
  <SettingsSection
    data-testid="connected-apps"
    title="Connected apps"
    description="Apps you connected to Veerify, such as a ChatGPT dot. Each one acts as you, only with the permissions and projects you chose. Change them, or disconnect to stop it at once."
  >
    <div v-if="isLoading" class="divide-y" data-testid="connected-apps-loading">
      <div v-for="i in 2" :key="i" class="space-y-1.5 px-4 py-3">
        <Skeleton class="h-4 w-40" />
        <Skeleton class="h-3.5 w-64" />
        <Skeleton class="h-3 w-48" />
      </div>
    </div>

    <div v-else-if="error" class="px-4 py-6 text-center" data-testid="connected-apps-error">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div
      v-else-if="apps.length === 0"
      class="p-8 text-center text-sm text-muted-foreground"
      data-testid="connected-apps-empty"
    >
      No connected apps. Connect one from the app itself, for example by adding Veerify as a ChatGPT app.
    </div>

    <div v-else class="divide-y">
      <div
        v-for="app in apps"
        :key="app.id"
        data-testid="connected-app-row"
        class="flex items-start justify-between gap-4 px-4 py-3"
      >
        <div class="min-w-0 space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <p class="truncate text-sm font-medium" data-testid="connected-app-name">{{ app.client.name }}</p>
            <Badge v-if="app.client.verifiedHost" variant="muted">{{ app.client.verifiedHost }}</Badge>
            <Badge v-else variant="warning">Not verified</Badge>
          </div>
          <p class="text-xs text-muted-foreground" data-testid="connected-app-scopes">{{ scopesText(app) }}</p>
          <p class="text-xs text-muted-foreground" data-testid="connected-app-projects">{{ projectsText(app) }}</p>
          <p class="text-xs text-muted-foreground">
            Connected {{ formatDate(app.createdAt) }} · Last used
            {{ app.lastUsedAt ? formatDate(app.lastUsedAt) : 'never' }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" as-child data-testid="connected-app-change">
            <NuxtLink :to="`/oauth/consent?grant=${encodeURIComponent(app.id)}`">
              <Icon name="lucide:sliders-horizontal" class="h-4 w-4" />
              Change
            </NuxtLink>
          </Button>
          <Button
            data-testid="connected-app-disconnect"
            variant="ghost"
            size="sm"
            class="text-destructive hover:text-destructive"
            @click="openConfirm(app)"
          >
            <Icon name="lucide:unplug" class="h-4 w-4" />
            Disconnect
          </Button>
        </div>
      </div>
    </div>

    <Dialog :open="!!confirming" @update:open="(open) => !open && closeConfirm()">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Disconnect app</DialogTitle>
          <DialogDescription>
            Disconnect "{{ confirming?.client.name }}"? It loses access right away. You can connect it again from the
            app.
          </DialogDescription>
        </DialogHeader>
        <p v-if="disconnectError" class="text-sm text-destructive" role="alert">{{ disconnectError }}</p>
        <DialogFooter>
          <Button variant="outline" :disabled="isDisconnecting" @click="closeConfirm">Cancel</Button>
          <Button
            data-testid="connected-app-disconnect-confirm"
            variant="destructive"
            :disabled="isDisconnecting"
            @click="disconnect"
          >
            <Icon v-if="isDisconnecting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Disconnect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { OAUTH_SCOPE_INFO } from '~/lib/oauth-scopes'

export default {
  name: 'SettingsConnectedApps',
  data() {
    return {
      apps: [],
      isLoading: true,
      error: null,
      confirming: null,
      isDisconnecting: false,
      disconnectError: '',
    }
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch('/api/user/connected-apps')
        this.apps = response.data || []
      } catch (err) {
        this.error = apiErrorMessage(err, 'Failed to load connected apps')
      } finally {
        this.isLoading = false
      }
    },
    scopesText(app) {
      return app.scopes.map((scope) => OAUTH_SCOPE_INFO[scope]?.label || scope).join(' · ')
    },
    projectsText(app) {
      const names = app.allProjects
        ? ['All projects']
        : app.projects.map((p) => (p.accessible ? p.name : 'a project you can no longer open'))
      if (app.includePersonal) names.unshift('Personal tasks')
      return names.length ? names.join(', ') : 'No projects'
    },
    formatDate(value) {
      return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
    },
    openConfirm(app) {
      this.disconnectError = ''
      this.confirming = app
    },
    closeConfirm() {
      // Not while the request runs: its result belongs to this dialog.
      if (this.isDisconnecting) return
      this.disconnectError = ''
      this.confirming = null
    },
    async disconnect() {
      if (!this.confirming) return
      const { id, client } = this.confirming
      this.isDisconnecting = true
      this.disconnectError = ''
      try {
        await $fetch(`/api/user/connected-apps/${encodeURIComponent(id)}`, { method: 'DELETE' })
        this.apps = this.apps.filter((app) => app.id !== id)
        toast.success(`${client.name} disconnected`)
        this.confirming = null
      } catch (err) {
        this.disconnectError = apiErrorMessage(err, 'Failed to disconnect')
      } finally {
        this.isDisconnecting = false
      }
    },
  },
}
</script>
