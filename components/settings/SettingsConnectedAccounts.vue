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
          :disabled="busy"
          data-testid="settings-github-disconnect"
          @click="startDisconnect"
        >
          Disconnect
        </Button>
        <Button v-else size="sm" :disabled="busy || !available" data-testid="settings-github-connect" @click="connect">
          <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Connect GitHub
        </Button>
      </div>
    </div>

    <Dialog :open="showPasswordDialog" @update:open="onPasswordDialogToggle">
      <DialogContent class="sm:max-w-[450px]" data-testid="settings-github-password-dialog">
        <DialogHeader>
          <DialogTitle>Set a password to disconnect GitHub</DialogTitle>
          <DialogDescription>
            GitHub is the only way you sign in to Veerify. Without it you could not sign in any more, so add a password
            first. From then on you sign in with your email and this password.
          </DialogDescription>
        </DialogHeader>
        <form class="space-y-4 py-2" @submit.prevent="setPasswordAndDisconnect">
          <div class="space-y-2">
            <Label for="github-disconnect-email">Email (you sign in with this)</Label>
            <Input
              id="github-disconnect-email"
              :model-value="email"
              type="email"
              autocomplete="username"
              readonly
              tabindex="-1"
            />
          </div>
          <div class="space-y-2">
            <Label for="github-disconnect-password">New password</Label>
            <Input
              id="github-disconnect-password"
              v-model="newPassword"
              type="password"
              autocomplete="new-password"
              placeholder="At least 8 characters"
              data-testid="settings-github-password"
              :disabled="busy"
            />
          </div>
          <div class="space-y-2">
            <Label for="github-disconnect-confirm">Confirm password</Label>
            <Input
              id="github-disconnect-confirm"
              v-model="confirmPassword"
              type="password"
              autocomplete="new-password"
              data-testid="settings-github-password-confirm"
              :disabled="busy"
            />
          </div>
          <div v-if="passwordError" class="space-y-2 text-sm text-destructive" role="alert">
            <p>{{ passwordError }}</p>
            <Button
              v-if="needsFreshSignIn"
              type="button"
              variant="outline"
              size="sm"
              :disabled="sendingPasswordLink || passwordLinkSent"
              data-testid="settings-github-add-password"
              @click="sendPasswordLink"
            >
              {{ passwordLinkSent ? 'Link sent' : 'Email me a link instead' }}
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="busy" @click="onPasswordDialogToggle(false)">
              Cancel
            </Button>
            <Button
              type="submit"
              :disabled="busy || !newPassword || !confirmPassword"
              data-testid="settings-github-password-submit"
            >
              <Icon v-if="busy" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Set password and disconnect
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
      body: 'A Veerify account has one GitHub account. Disconnect the one it has first, then connect the other.',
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
 * client). Connect links it; Disconnect unlinks it. better-auth refuses to remove the last way to sign in, so for a
 * user who only signs in with GitHub, Disconnect first asks for a password in a dialog (`POST /api/user/password`;
 * an email link to `/reset-password` when the sign-in is too old). A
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
      showPasswordDialog: false,
      newPassword: '',
      confirmPassword: '',
      passwordError: '',
      needsFreshSignIn: false,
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
        // The server starts Connect GitHub with the move request tied to its OAuth state; GitHub comes next.
        const result = await $fetch('/api/user/github-move', { method: 'POST' })
        window.location.href = result.data.url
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

    async startDisconnect() {
      // A password set meanwhile (email link in another tab) means no dialog.
      this.busy = true
      try {
        const accounts = await authClient.listAccounts()
        if (accounts.data) this.accounts = accounts.data
      } catch {
        // Keep the list we have; better-auth still refuses to remove the last sign-in method.
      } finally {
        this.busy = false
      }
      if (!this.githubAccount) return
      if (!this.githubIsOnlySignIn) {
        this.disconnect()
        return
      }
      this.newPassword = ''
      this.confirmPassword = ''
      this.passwordError = ''
      this.needsFreshSignIn = false
      this.passwordLinkSent = false
      this.showPasswordDialog = true
    },

    onPasswordDialogToggle(open) {
      if (this.busy && !open) return
      this.showPasswordDialog = open
      if (!open) {
        this.newPassword = ''
        this.confirmPassword = ''
      }
    },

    /** GitHub is the only sign-in: add a password (`POST /api/user/password`), then unlink GitHub. */
    async setPasswordAndDisconnect() {
      this.passwordError = ''
      this.needsFreshSignIn = false
      if (this.newPassword.length < 8) {
        this.passwordError = 'Use at least 8 characters.'
        return
      }
      if (this.newPassword !== this.confirmPassword) {
        this.passwordError = 'The passwords do not match.'
        return
      }
      this.busy = true
      try {
        await $fetch('/api/user/password', { method: 'POST', body: { password: this.newPassword } })
      } catch (err) {
        const code = err?.data?.data?.error?.details?.code
        if (code === 'SESSION_NOT_FRESH') {
          this.needsFreshSignIn = true
          this.passwordError =
            'For your safety, setting a password needs a recent sign-in. Sign out and sign in with GitHub again, or get an email link to set it.'
        } else if (code !== 'PASSWORD_ALREADY_SET') {
          this.passwordError = err?.data?.data?.error?.message || 'Could not set the password.'
        }
        if (code !== 'PASSWORD_ALREADY_SET') {
          this.busy = false
          return
        }
      }
      this.newPassword = ''
      this.confirmPassword = ''
      this.showPasswordDialog = false
      this.busy = false
      await this.disconnect()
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
              : result.error.code === 'SESSION_NOT_FRESH'
                ? 'For your safety, disconnecting needs a recent sign-in. Sign out, sign in again, then disconnect.'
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
