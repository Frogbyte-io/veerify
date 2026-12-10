<template>
  <Card data-testid="workspace-github-card">
    <CardHeader>
      <div class="flex items-start justify-between gap-4">
        <div>
          <CardTitle role="heading" aria-level="2" class="flex items-center gap-2">
            <Icon name="lucide:github" class="h-5 w-5" />
            GitHub
          </CardTitle>
          <CardDescription>
            Connect the GitHub accounts or organizations whose repositories this workspace works with. Each project's
            Tasks settings show which accounts are connected.
          </CardDescription>
        </div>
        <Button
          v-if="canConnect"
          size="sm"
          :disabled="connecting"
          data-testid="workspace-github-connect"
          @click="connect"
        >
          <Icon v-if="connecting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:plus" class="mr-2 h-4 w-4" />
          Connect GitHub
        </Button>
      </div>
    </CardHeader>
    <CardContent>
      <div v-if="isLoading" class="space-y-3">
        <Skeleton v-for="n in 2" :key="n" class="h-14 w-full" />
      </div>

      <p
        v-else-if="notConfigured"
        class="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground"
        data-testid="workspace-github-not-configured"
      >
        GitHub is not set up on this server. A server admin sets up the Veerify GitHub App first (see
        docs/github-app.md).
      </p>

      <div v-else-if="error" class="py-6 text-center">
        <p class="mb-2 text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" data-testid="workspace-github-retry" @click="load">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Retry
        </Button>
      </div>

      <div v-else class="space-y-4">
        <p v-if="!setup.canManage" class="text-sm text-muted-foreground" data-testid="workspace-github-readonly">
          Connecting and disconnecting GitHub needs a browser sign-in.
        </p>

        <p
          v-if="setup.installations.length === 0"
          class="py-4 text-center text-sm text-muted-foreground"
          data-testid="workspace-github-empty"
        >
          No GitHub account connected yet.
        </p>

        <ul v-else class="divide-y rounded-md border" data-testid="workspace-github-installations">
          <li
            v-for="installation in setup.installations"
            :key="installation.id"
            class="flex items-center justify-between gap-3 px-3 py-2"
            :data-testid="`workspace-github-installation-${installation.accountLogin}`"
          >
            <div class="flex min-w-0 items-center gap-2">
              <Icon
                :name="installation.accountType === 'Organization' ? 'lucide:building-2' : 'lucide:user'"
                class="h-4 w-4 shrink-0 text-muted-foreground"
              />
              <span class="truncate font-medium">{{ installation.accountLogin }}</span>
              <Badge variant="outline" class="text-xs font-normal">
                {{ installation.repositorySelection === 'all' ? 'All repositories' : 'Selected repositories' }}
              </Badge>
              <Badge v-if="installation.suspended" variant="destructive" class="text-xs">Suspended</Badge>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Button as="a" variant="ghost" size="sm" :href="installation.settingsUrl" target="_blank" rel="noopener">
                <Icon name="lucide:external-link" class="mr-1 h-4 w-4" />
                On GitHub
              </Button>
              <Button
                v-if="setup.canManage"
                variant="ghost"
                size="sm"
                class="text-destructive"
                :data-testid="`workspace-github-disconnect-${installation.accountLogin}`"
                @click="disconnecting = installation"
              >
                Disconnect
              </Button>
            </div>
          </li>
        </ul>
      </div>
      <WorkspaceGithubLegacy v-if="!isLoading && !notConfigured" :organization-id="organizationId" class="mt-6" />
    </CardContent>

    <Dialog :open="!!disconnecting" @update:open="disconnecting = $event ? disconnecting : null">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Disconnect {{ disconnecting?.accountLogin }}</DialogTitle>
          <DialogDescription>
            Veerify stops using this GitHub account in every project of the workspace. The Veerify app stays installed
            on GitHub until you uninstall it there.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="disconnecting = null">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="removing"
            data-testid="workspace-github-disconnect-confirm"
            @click="disconnect"
          >
            <Icon v-if="removing" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Disconnect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { GITHUB_INSTALL_OUTCOMES, isGithubNotConfigured } from '~/lib/github-install'

/** Workspace settings → GitHub (workspace owners and admins): the workspace's GitHub App installations. */
export default {
  name: 'WorkspaceGithub',

  props: {
    /** The workspace the settings page shows. */
    organizationId: { type: String, required: true },
  },

  data() {
    return {
      isLoading: true,
      error: null,
      notConfigured: false,
      setup: { canManage: false, installations: [] },
      connecting: false,
      disconnecting: null,
      removing: false,
    }
  },

  computed: {
    canConnect() {
      return !this.isLoading && !this.error && !this.notConfigured && this.setup.canManage
    },
  },

  mounted() {
    this.showOutcome()
    this.load()
  },

  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      this.notConfigured = false
      try {
        // The workspace this page shows, never the session's active one (another tab may have switched it).
        const response = await $fetch('/api/workspace/github', { query: { organizationId: this.organizationId } })
        this.setup = response.data
      } catch (err) {
        // 503 GITHUB_NOT_CONFIGURED: the server has no GitHub App; show that instead of an error.
        if (isGithubNotConfigured(err)) this.notConfigured = true
        else this.error = apiErrorMessage(err, 'Could not load the GitHub settings')
      } finally {
        this.isLoading = false
      }
    },

    // After the install flow GitHub sends the browser back with ?github=<outcome>: say what happened once.
    showOutcome() {
      const outcome = this.$route.query.github
      if (typeof outcome !== 'string') return
      const message = Object.hasOwn(GITHUB_INSTALL_OUTCOMES, outcome) ? GITHUB_INSTALL_OUTCOMES[outcome] : undefined
      if (message) {
        if (outcome === 'connected') toast.success(message)
        else if (outcome === 'requested') toast.info(message)
        else toast.error(message)
      }
      const query = { ...this.$route.query }
      delete query.github
      this.$router.replace({ query })
    },

    async connect() {
      this.connecting = true
      try {
        // The workspace this page shows: another tab may have switched the session's active workspace since.
        const response = await $fetch('/api/workspace/github/install', {
          method: 'POST',
          body: { organizationId: this.organizationId },
        })
        window.location.assign(response.data.url)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not start connecting GitHub'))
        this.connecting = false
      }
    },

    async disconnect() {
      const installation = this.disconnecting
      if (!installation) return
      this.removing = true
      try {
        await $fetch(`/api/workspace/github/installations/${encodeURIComponent(installation.id)}`, {
          method: 'DELETE',
          query: { organizationId: this.organizationId },
        })
        this.setup.installations = this.setup.installations.filter((item) => item.id !== installation.id)
        this.disconnecting = null
        toast.success(`Disconnected ${installation.accountLogin}`)
      } catch (err) {
        if (err?.statusCode === 404 || err?.response?.status === 404) {
          // Already gone from this workspace (another tab, or uninstalled on GitHub): show the current list.
          this.disconnecting = null
          toast.info(`${installation.accountLogin} is no longer connected`)
          this.load()
          return
        }
        toast.error(apiErrorMessage(err, 'Could not disconnect GitHub'))
      } finally {
        this.removing = false
      }
    },
  },
}
</script>
