<template>
  <div class="grid gap-6" data-testid="project-api-keys">
    <SettingsSection
      title="API keys"
      description="Server keys let your own backend send data into this project. One key works for every tool that accepts it."
    >
      <SettingsRow
        v-if="!modules.supportEnabled && !modules.newsletterEnabled"
        icon="lucide:layout-grid"
        label="No tool uses server keys yet"
        description="Inbox website forms and Newsletter signups take server keys. Switch one on in Tools."
        muted
        data-testid="project-api-keys-no-tools"
      />
      <SettingsRow
        v-if="modules.supportEnabled"
        icon="lucide:inbox"
        label="Inbox website forms"
        description="Submit a form from your site's backend into a conversation."
      />
      <SettingsRow
        v-if="modules.newsletterEnabled"
        icon="lucide:mail"
        label="Newsletter signups"
        description="Add subscribers from your server, and mark them confirmed on lists that allow it."
      />
      <div class="flex gap-3 bg-warning/10 px-4 py-3 text-sm" data-testid="project-api-keys-secret-note">
        <Icon name="lucide:shield-alert" class="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <div class="space-y-1">
          <p class="font-medium">Keep server keys secret</p>
          <p class="text-[13px] text-muted-foreground">
            A server key skips the allowed-websites check, the hidden spam field and the per-visitor limits (it has its
            own per-key limits), and can start newsletter subscriptions as confirmed. Store it as a secret on your
            server and send it as
            <code class="text-xs">Authorization: Bearer vfy_srv_…</code>. Never put it in browser code, a mobile app or
            a public repository. If one leaks, revoke it and create a new one.
          </p>
          <p class="text-[13px] text-muted-foreground">
            Forms and signups that run in the browser don't need a key: they use the form's or list's public ID and its
            allowed websites.
          </p>
        </div>
      </div>
    </SettingsSection>

    <SettingsSection title="Server keys" description="Create one key per site or service, so you can revoke it alone.">
      <template #actions>
        <Button size="sm" data-testid="project-server-key-create" @click="openCreateDialog">
          <Icon name="lucide:plus" class="mr-1.5 h-4 w-4" />
          Create server key
        </Button>
      </template>

      <div v-if="isLoading" class="space-y-2 p-4">
        <Skeleton v-for="n in 2" :key="n" class="h-10 w-full" />
      </div>

      <div v-else-if="error" class="p-4 text-center">
        <p class="mb-2 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="loadKeys">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>

      <p v-else-if="keys.length === 0" class="px-4 py-6 text-center text-sm text-muted-foreground">
        No server keys yet.
      </p>

      <template v-else>
        <SettingsRow
          v-for="apiKey in keys"
          :key="apiKey.id"
          icon="lucide:key-round"
          :muted="Boolean(apiKey.revokedAt)"
          data-testid="project-server-key-row"
        >
          <template #label>
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate">{{ apiKey.name }}</span>
              <Badge v-if="apiKey.revokedAt" variant="danger">Revoked</Badge>
            </span>
          </template>
          <template #description>
            <span class="block font-mono">{{ apiKey.keyPrefix }}…</span>
            <span class="block">
              Created {{ formatDate(apiKey.createdAt) }} · Last used
              {{ apiKey.lastUsedAt ? formatDate(apiKey.lastUsedAt) : 'never' }}
            </span>
          </template>
          <Button
            v-if="!apiKey.revokedAt"
            variant="ghost"
            size="sm"
            class="text-destructive hover:text-destructive"
            @click="openRevokeDialog(apiKey)"
          >
            <Icon name="lucide:trash-2" class="mr-1.5 h-4 w-4" />
            Revoke
          </Button>
        </SettingsRow>
      </template>
    </SettingsSection>

    <p class="text-[13px] text-muted-foreground" data-testid="project-api-keys-app-keys-note">
      <template v-if="modules.feedbackEnabled">
        Looking for app keys? Keys that post feedback from your desktop or mobile app belong to one product and are not
        secret, so they live in
        <NuxtLink to="/feedback/settings?tab=app-keys" class="underline hover:no-underline"
          >Feedback settings → App keys</NuxtLink
        >.
      </template>
      Personal keys for agents and MCP are in
      <NuxtLink to="/settings?tab=api-keys" class="underline hover:no-underline">your account settings</NuxtLink>.
    </p>

    <Dialog :open="showCreateDialog" @update:open="showCreateDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Create server key</DialogTitle>
          <DialogDescription>Name it after the site or service that will use it.</DialogDescription>
        </DialogHeader>
        <div class="space-y-2 py-4">
          <Label for="project-server-key-name">Name</Label>
          <Input
            id="project-server-key-name"
            v-model="newKeyName"
            maxlength="60"
            placeholder="e.g. DotMatrixLabs web shop"
            @keydown.enter.prevent="createKey"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showCreateDialog = false">Cancel</Button>
          <Button
            data-testid="project-server-key-create-confirm"
            :disabled="isCreating || !newKeyName.trim()"
            @click="createKey"
          >
            <Icon v-if="isCreating" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="showKeyDialog" @update:open="onKeyDialogToggle">
      <DialogContent class="sm:max-w-[550px]">
        <DialogHeader>
          <DialogTitle>Your new server key</DialogTitle>
          <DialogDescription>
            Copy it now and store it as a secret on your server. You won't be able to see it again.
          </DialogDescription>
        </DialogHeader>
        <div class="relative py-4">
          <pre
            data-testid="project-server-key-value"
            class="whitespace-pre-wrap break-all rounded-md bg-muted px-4 py-3 pr-12 font-mono text-sm"
            >{{ createdKey }}</pre
          >
          <Button
            variant="ghost"
            size="icon"
            class="absolute right-2 top-6 h-7 w-7"
            :title="copiedKey ? 'Copied!' : 'Copy key'"
            @click="copyKey"
          >
            <Icon :name="copiedKey ? 'lucide:check' : 'lucide:copy'" class="h-4 w-4" />
          </Button>
        </div>
        <DialogFooter>
          <Button data-testid="project-server-key-done" @click="closeKeyDialog">Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="showRevokeDialog" @update:open="showRevokeDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle class="text-destructive">Revoke server key</DialogTitle>
          <DialogDescription>
            Revoke "{{ revokingKey?.name }}"? Every site or service using it stops working right away. This cannot be
            undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showRevokeDialog = false">Cancel</Button>
          <Button variant="destructive" :disabled="isRevoking" @click="revokeKey">
            <Icon v-if="isRevoking" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Revoke
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { resolveProjectModules } from '~/lib/modules'

/**
 * Project settings → API keys: the project's server keys (`vfy_srv_`, `project_api_key.kind = 'server'`).
 * One key serves every tool that takes one (Inbox website forms, newsletter signups). Project admins only.
 */

export default {
  name: 'ProjectSettingsApiKeys',
  props: {
    project: {
      type: Object,
      required: true,
    },
  },
  data() {
    return {
      keys: [],
      isLoading: true,
      error: null,
      showCreateDialog: false,
      newKeyName: '',
      isCreating: false,
      showKeyDialog: false,
      createdKey: '',
      copiedKey: false,
      showRevokeDialog: false,
      revokingKey: null,
      isRevoking: false,
      loadToken: 0,
    }
  },
  computed: {
    modules() {
      return resolveProjectModules(this.project?.settings)
    },
    projectSlug() {
      return this.project?.slug || ''
    },
  },
  watch: {
    projectSlug() {
      this.loadKeys()
    },
  },
  async mounted() {
    await this.loadKeys()
  },
  methods: {
    keysUrl() {
      return `/api/projects/${this.projectSlug}/api-keys`
    },
    formatDate(value) {
      return new Date(value).toLocaleDateString()
    },
    async loadKeys() {
      // Only the latest request may write: a slow answer for a previous project must not land here.
      const token = ++this.loadToken
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.keysUrl(), { params: { kind: 'server' } })
        if (token !== this.loadToken) return
        this.keys = Array.isArray(response?.data) ? response.data : []
      } catch (err) {
        if (token !== this.loadToken) return
        this.error = err?.data?.error?.message || err?.statusMessage || 'Failed to load server keys'
      } finally {
        if (token === this.loadToken) this.isLoading = false
      }
    },
    openCreateDialog() {
      this.newKeyName = ''
      this.showCreateDialog = true
    },
    async createKey() {
      const name = this.newKeyName.trim()
      if (!name || this.isCreating) return
      this.isCreating = true
      const slug = this.projectSlug
      try {
        const response = await $fetch(this.keysUrl(), { method: 'POST', body: { name, kind: 'server' } })
        // The project changed while this was in flight: the key belongs to the old list.
        if (slug !== this.projectSlug) return
        const { key, ...summary } = response?.data || {}
        this.keys = [summary, ...this.keys]
        this.createdKey = key
        this.copiedKey = false
        this.showCreateDialog = false
        this.showKeyDialog = true
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Failed to create server key')
      } finally {
        this.isCreating = false
      }
    },
    onKeyDialogToggle(open) {
      if (open) this.showKeyDialog = true
      else this.closeKeyDialog()
    },
    closeKeyDialog() {
      this.showKeyDialog = false
      this.createdKey = ''
      this.copiedKey = false
    },
    async copyKey() {
      try {
        await navigator.clipboard.writeText(this.createdKey)
      } catch {
        // Non-secure origins have no Clipboard API; fall back like the app keys dialog does.
        const el = document.createElement('textarea')
        el.value = this.createdKey
        document.body.appendChild(el)
        el.select()
        const copied = document.execCommand('copy')
        document.body.removeChild(el)
        if (!copied) {
          toast.error('Could not copy. Select the key and copy it by hand.')
          return
        }
      }
      this.copiedKey = true
    },
    openRevokeDialog(apiKey) {
      this.revokingKey = apiKey
      this.showRevokeDialog = true
    },
    async revokeKey() {
      if (!this.revokingKey) return
      this.isRevoking = true
      try {
        await $fetch(`${this.keysUrl()}/${this.revokingKey.id}`, { method: 'DELETE' })
        toast.success('Server key revoked')
        this.showRevokeDialog = false
        await this.loadKeys()
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Failed to revoke server key')
      } finally {
        this.isRevoking = false
      }
    },
  },
}
</script>
