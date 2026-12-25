<template>
  <NuxtLayout name="clean">
    <AuthCard title="Sign in to the app" :loading="view === 'loading'">
      <div class="grid gap-4" data-testid="app-sign-in">
        <div v-if="view === 'loading'" class="grid gap-3" data-testid="app-sign-in-loading">
          <Skeleton class="h-4 w-full" />
          <Skeleton class="h-8 w-full" />
        </div>

        <p v-else-if="view === 'invalid'" class="text-center text-sm" role="alert" data-testid="app-sign-in-invalid">
          Start again from the Veerify app.
        </p>

        <div v-else-if="view === 'error'" class="grid gap-3 text-center" data-testid="app-sign-in-error">
          <p class="text-sm text-destructive" role="alert">{{ error }}</p>
          <Button type="button" variant="outline" class="w-full" @click="retry">Try again</Button>
        </div>

        <div v-else-if="view === 'github'" class="grid gap-3 text-center" data-testid="app-sign-in-github">
          <p class="text-sm text-muted-foreground">Taking you to GitHub…</p>
          <Button type="button" variant="outline" class="w-full" @click="signInWithGithub()">
            <Icon name="lucide:github" class="mr-2 h-4 w-4" />
            Continue with GitHub
          </Button>
        </div>

        <div v-else-if="view === 'returning'" class="grid gap-3 text-center" data-testid="app-sign-in-returning">
          <p class="text-sm">Returning to the app…</p>
          <Button type="button" variant="outline" class="w-full" :disabled="isSubmitting" @click="handOver">
            Try again
          </Button>
        </div>

        <div v-else class="grid gap-3 text-center" data-testid="app-sign-in-confirm">
          <p class="break-words text-sm text-muted-foreground" data-testid="app-sign-in-email">{{ user.email }}</p>
          <p class="text-sm font-medium">
            Only continue if you just started signing in from the Veerify app on this phone.
          </p>
          <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
          <Button
            type="button"
            class="w-full"
            :disabled="isSubmitting"
            data-testid="app-sign-in-continue"
            @click="handOver"
          >
            <Icon v-if="isSubmitting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            <span class="truncate">Continue as {{ user.name || user.email }}</span>
          </Button>
          <Button type="button" variant="ghost" class="w-full" :disabled="isSubmitting" @click="useAnotherAccount">
            Use a different GitHub account
          </Button>
        </div>
      </div>
    </AuthCard>
  </NuxtLayout>
</template>

<script>
import { BASE64URL_256_BITS, isAndroidAppId, signedInUrlPrefix } from '~/lib/android-app'
import { apiErrorStatus } from '~/lib/api-error'
import { authClient } from '~/lib/auth-client'
import { fetchPublicAuthSession } from '~/lib/public-auth-handoff'

// Only our own wording: the query is attacker-controlled, so its text is never shown.
const GITHUB_ERRORS = {
  access_denied: 'GitHub sign-in was cancelled.',
  account_not_linked:
    'A Veerify account already uses that email. Sign in to the app with your password, then connect GitHub in Settings.',
}
const GITHUB_FAILED = 'GitHub sign-in did not work.'

/** Marks that this attempt already went to GitHub on its own, so coming back without a session cannot loop. */
const STARTED_KEY = 'veerify:app-sign-in-started'

export default {
  name: 'AppSignInPage',
  data() {
    return {
      view: 'loading',
      user: null,
      error: '',
      // What Try again repeats: looking for a session, or GitHub.
      retryLoads: false,
      isSubmitting: false,
    }
  },
  computed: {
    challenge() {
      const value = this.$route.query.challenge
      return typeof value === 'string' && BASE64URL_256_BITS.test(value) ? value : ''
    },
    app() {
      const value = this.$route.query.app
      return isAndroidAppId(value) ? value : ''
    },
    pagePath() {
      return `/app-sign-in?${new URLSearchParams({ challenge: this.challenge, app: this.app })}`
    },
  },
  mounted() {
    useHead({ title: 'Sign in to the app' })
    this.load()
  },
  methods: {
    async load() {
      if (!this.challenge || !this.app) {
        this.view = 'invalid'
        return
      }
      this.view = 'loading'
      this.error = ''
      const failed = this.$route.query.error
      if (failed !== undefined) {
        this.showError(Object.hasOwn(GITHUB_ERRORS, failed) ? GITHUB_ERRORS[failed] : GITHUB_FAILED)
        return
      }
      let user
      try {
        ;({ user } = await fetchPublicAuthSession())
      } catch {
        this.showError('Could not check whether you are signed in.', { retryLoads: true })
        return
      }
      if (user) {
        this.user = user
        this.view = 'confirm'
      } else if (window.sessionStorage.getItem(STARTED_KEY) === this.challenge) {
        this.showError(GITHUB_FAILED)
      } else {
        window.sessionStorage.setItem(STARTED_KEY, this.challenge)
        await this.signInWithGithub()
      }
    },
    showError(message, { retryLoads = false } = {}) {
      this.error = message
      this.retryLoads = retryLoads
      this.view = 'error'
    },
    retry() {
      if (this.retryLoads) this.load()
      else this.signInWithGithub()
    },
    useAnotherAccount() {
      this.signInWithGithub({ chooseAccount: true })
    },
    async signInWithGithub({ chooseAccount = false } = {}) {
      this.view = 'github'
      try {
        const { data, error } = await authClient.signIn.social({
          provider: 'github',
          callbackURL: this.pagePath,
          errorCallbackURL: this.pagePath,
          disableRedirect: true,
        })
        if (error || !data?.url) throw new Error('GitHub sign-in could not start')
        const url = new URL(data.url)
        // GitHub otherwise signs the same account in again without asking.
        if (chooseAccount) url.searchParams.set('prompt', 'select_account')
        window.location.assign(url.toString())
      } catch {
        this.showError(GITHUB_FAILED)
      }
    },
    /** Every call gets a new code. */
    async handOver() {
      this.isSubmitting = true
      this.error = ''
      try {
        const response = await $fetch('/api/user/app-sign-in', {
          method: 'POST',
          body: { challenge: this.challenge, app: this.app },
        })
        const url = response?.data?.url
        if (typeof url !== 'string' || !url.startsWith(signedInUrlPrefix(this.app))) throw new Error('No app URL')
        this.view = 'returning'
        window.location.assign(url)
      } catch (err) {
        if (apiErrorStatus(err) === 401) {
          // Signed out meanwhile: start over.
          window.sessionStorage.removeItem(STARTED_KEY)
          await this.load()
          return
        }
        this.error = 'Could not return to the app. Try again.'
        this.view = 'confirm'
      } finally {
        this.isSubmitting = false
      }
    },
  },
}
</script>
