<template>
  <div data-testid="settings-connected-accounts">
    <h3 class="font-medium mb-1">Connected accounts</h3>
    <p class="mb-4 text-sm text-muted-foreground">
      Sign in with GitHub, and let Veerify act as you on GitHub issues of your projects.
    </p>

    <div v-if="isLoading" class="space-y-2">
      <Skeleton class="h-14 w-full" />
    </div>

    <div v-else-if="error" class="rounded-md border p-4 text-center">
      <p class="mb-2 text-sm text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else class="flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3">
      <div class="flex min-w-0 items-center gap-3">
        <Icon name="lucide:github" class="h-5 w-5 shrink-0" />
        <div class="min-w-0">
          <p class="text-sm font-medium">GitHub</p>
          <p class="truncate text-xs text-muted-foreground" data-testid="settings-github-status">
            <template v-if="githubAccount"> Connected{{ githubLogin ? ` as ${githubLogin}` : '' }} </template>
            <template v-else-if="!available">GitHub sign-in isn't available on this server.</template>
            <template v-else>Not connected</template>
          </p>
        </div>
      </div>
      <Button
        v-if="githubAccount"
        variant="outline"
        size="sm"
        :disabled="busy"
        data-testid="settings-github-disconnect"
        @click="disconnect"
      >
        Disconnect
      </Button>
      <Button v-else size="sm" :disabled="busy || !available" data-testid="settings-github-connect" @click="connect">
        <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
        Connect GitHub
      </Button>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { authClient } from '~/lib/auth-client'

const RETURN_PATH = '/settings?tab=integrations'

/**
 * Settings → Integrations: the user's GitHub account (better-auth account linking, on the Veerify GitHub App's OAuth
 * client). Connect links it; Disconnect unlinks it (better-auth refuses to remove the last way to sign in).
 */
export default {
  name: 'SettingsConnectedAccounts',

  data() {
    return { isLoading: true, error: null, available: false, accounts: [], githubLogin: null, busy: false }
  },

  computed: {
    githubAccount() {
      return this.accounts.find((item) => item.providerId === 'github') || null
    },
  },

  mounted() {
    if (this.$route.query.github === 'link-failed') {
      toast.error('Connecting GitHub did not work. Is that GitHub account already used by another Veerify user?')
      const query = { ...this.$route.query }
      delete query.github
      this.$router.replace({ query })
    }
    this.load()
  },

  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      try {
        const [providers, accounts, session] = await Promise.all([
          $fetch('/api/public/auth/providers'),
          authClient.listAccounts(),
          authClient.getSession(),
        ])
        if (accounts.error) throw new Error(accounts.error.message || 'Could not load your connected accounts')
        this.available = Boolean(providers?.data?.github)
        this.accounts = accounts.data || []
        this.githubLogin = session?.data?.user?.githubLogin || null
      } catch (err) {
        this.error = err instanceof Error ? err.message : 'Could not load your connected accounts'
      } finally {
        this.isLoading = false
      }
    },

    async connect() {
      this.busy = true
      try {
        const result = await authClient.linkSocial({
          provider: 'github',
          callbackURL: RETURN_PATH,
          errorCallbackURL: `${RETURN_PATH}&github=link-failed`,
        })
        // On success the browser is on its way to GitHub.
        if (result?.error) {
          toast.error(result.error.message || 'Could not connect GitHub')
          this.busy = false
        }
      } catch {
        toast.error('Could not connect GitHub')
        this.busy = false
      }
    },

    async disconnect() {
      this.busy = true
      try {
        const result = await authClient.unlinkAccount({
          providerId: 'github',
          accountId: this.githubAccount.accountId,
        })
        if (result?.error) {
          toast.error(
            result.error.message || 'Could not disconnect GitHub. Set a password first if GitHub is how you sign in.'
          )
          return
        }
        toast.success('GitHub disconnected')
        await this.load()
      } catch {
        toast.error('Could not disconnect GitHub')
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
