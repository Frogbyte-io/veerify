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

    <div v-else class="space-y-3">
      <div
        v-if="linkProblem"
        class="rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm"
        role="alert"
        data-testid="settings-github-link-problem"
      >
        <p class="font-medium">{{ linkProblem.title }}</p>
        <p class="mt-1 text-muted-foreground">{{ linkProblem.body }}</p>
        <ul v-if="linkProblem.steps" class="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li v-for="step in linkProblem.steps" :key="step">{{ step }}</li>
        </ul>
        <div class="mt-3 flex flex-wrap gap-2">
          <Button
            v-if="linkProblem.canMove && !githubAccount"
            size="sm"
            :disabled="busy || !available"
            data-testid="settings-github-move"
            @click="moveHere"
          >
            <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Move GitHub to this account
          </Button>
          <Button variant="ghost" size="sm" :disabled="busy" @click="linkProblem = null">Dismiss</Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3">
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
          :disabled="busy || githubIsOnlySignIn"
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

      <div
        v-if="githubIsOnlySignIn"
        class="flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3"
        data-testid="settings-github-only-sign-in"
      >
        <p class="min-w-0 flex-1 text-xs text-muted-foreground">
          GitHub is the only way you sign in to this account. To disconnect it, add a password first: we email
          {{ email }} a link to set one.
        </p>
        <Button
          variant="outline"
          size="sm"
          :disabled="sendingPasswordLink || passwordLinkSent"
          data-testid="settings-github-add-password"
          @click="sendPasswordLink"
        >
          <Icon v-if="sendingPasswordLink" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          {{ passwordLinkSent ? 'Link sent' : 'Email me a link' }}
        </Button>
      </div>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { authClient } from '~/lib/auth-client'

const RETURN_PATH = '/settings?tab=integrations'

/** What a failed Connect GitHub means and what to do about it, by better-auth's `error` code. */
function describeLinkError(code) {
  if (code === 'account_already_linked_to_different_user') {
    return {
      title: 'That GitHub account signs in to another Veerify account',
      body: 'A GitHub account can belong to one Veerify account at a time. To use it here, either:',
      steps: [
        'Move it here. You confirm on GitHub; the other Veerify account stops signing in with GitHub and we email it. It can still sign in with an email link or a password.',
        'Or sign in to the other Veerify account and disconnect GitHub in Settings → Integrations (add a password there first if GitHub is how it signs in), then connect it here.',
      ],
      canMove: true,
    }
  }
  if (code === 'target_has_github') {
    return {
      title: 'This account already has a GitHub account',
      body: 'Disconnect the GitHub account on this Veerify account first, then move the other one here.',
    }
  }
  if (code === 'access_denied') {
    return { title: 'GitHub was not connected', body: 'You cancelled on GitHub. Nothing changed.' }
  }
  return {
    title: 'Connecting GitHub did not work',
    body: 'Nothing changed. Try again; if it keeps failing, sign out of GitHub, sign in as the account you want, and connect again.',
  }
}

/**
 * Settings → Integrations: the user's GitHub account (better-auth account linking, on the Veerify GitHub App's OAuth
 * client). Connect links it; Disconnect unlinks it. better-auth refuses to remove the last way to sign in, so a user
 * who only signs in with GitHub is offered a password link first (`/reset-password` creates the password login). A
 * GitHub account that belongs to another Veerify user can be moved here (`POST /api/user/github-move`, then a fresh
 * GitHub round trip; server/services/auth/github-move.ts).
 */
export default {
  name: 'SettingsConnectedAccounts',

  data() {
    return {
      isLoading: true,
      error: null,
      available: false,
      accounts: [],
      githubLogin: null,
      email: '',
      busy: false,
      linkProblem: null,
      sendingPasswordLink: false,
      passwordLinkSent: false,
    }
  },

  computed: {
    githubAccount() {
      return this.accounts.find((item) => item.providerId === 'github') || null
    },
    githubIsOnlySignIn() {
      return Boolean(this.githubAccount) && this.accounts.length === 1
    },
  },

  mounted() {
    const query = { ...this.$route.query }
    if (query.github === 'link-failed') {
      this.linkProblem = describeLinkError(typeof query.error === 'string' ? query.error : '')
    } else if (query.github === 'moved') {
      toast.success('GitHub moved to this account. The other Veerify account no longer signs in with GitHub.')
    }
    if (query.github || query.error) {
      delete query.github
      delete query.error
      delete query.error_description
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
        this.email = session?.data?.user?.email || ''
      } catch (err) {
        this.error = err instanceof Error ? err.message : 'Could not load your connected accounts'
      } finally {
        this.isLoading = false
      }
    },

    async startGithubLink() {
      const result = await authClient.linkSocial({
        provider: 'github',
        callbackURL: RETURN_PATH,
        errorCallbackURL: `${RETURN_PATH}&github=link-failed`,
      })
      // On success the browser is on its way to GitHub.
      if (result?.error) throw new Error(result.error.message || 'Could not connect GitHub')
    },

    async connect() {
      this.busy = true
      try {
        await this.startGithubLink()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not connect GitHub')
        this.busy = false
      }
    },

    async moveHere() {
      this.busy = true
      try {
        await $fetch('/api/user/github-move', { method: 'POST' })
        await this.startGithubLink()
      } catch (err) {
        const message = err?.data?.data?.error?.message || err?.data?.message
        toast.error(message || (err instanceof Error ? err.message : 'Could not move GitHub'))
        this.busy = false
      }
    },

    async sendPasswordLink() {
      if (!this.email) return
      this.sendingPasswordLink = true
      try {
        const result = await authClient.requestPasswordReset({ email: this.email, redirectTo: '/reset-password' })
        if (result?.error) throw new Error(result.error.message || 'Could not send the link')
        this.passwordLinkSent = true
        toast.success(`We sent a link to ${this.email}. Set a password there, then come back to disconnect GitHub.`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not send the link')
      } finally {
        this.sendingPasswordLink = false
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
            result.error.code === 'FAILED_TO_UNLINK_LAST_ACCOUNT'
              ? 'GitHub is the only way you sign in. Add a password first.'
              : result.error.message || 'Could not disconnect GitHub'
          )
          await this.load()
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
