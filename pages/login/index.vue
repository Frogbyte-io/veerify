<template>
  <NuxtLayout name="clean">
    <AuthCard title="Welcome back" description="Sign in to your account to continue">
      <div class="grid gap-5">
        <!-- Social Sign In Buttons -->
        <div class="flex flex-col gap-3">
          <AuthGithubButton :disabled="isLoading" @click="handleGitHubSignIn" />
        </div>

        <!-- Divider -->
        <div
          class="after:border-border relative text-center text-[13px] after:absolute after:inset-0 after:top-1/2 after:z-0 after:flex after:items-center after:border-t"
        >
          <span class="bg-card text-muted-foreground relative z-10 px-2"> Or continue with email </span>
        </div>

        <!-- Login Method Toggle. In the native app only when Android opens this server's links there. -->
        <div v-if="!inApp || opensLinks" class="flex rounded-md bg-muted p-0.5">
          <button
            type="button"
            class="flex-1 rounded-[5px] px-3 py-1 text-[13px] font-medium transition-colors"
            :class="
              loginMethod === 'password'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="loginMethod = 'password'"
          >
            Password
          </button>
          <button
            type="button"
            class="flex-1 rounded-[5px] px-3 py-1 text-[13px] font-medium transition-colors"
            :class="
              loginMethod === 'magic-link'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="loginMethod = 'magic-link'"
          >
            Magic Link
          </button>
        </div>

        <!-- Password Form -->
        <form v-if="loginMethod === 'password'" @submit.prevent="handleSubmit">
          <div class="grid gap-4">
            <div class="grid gap-2">
              <Label for="email">Email</Label>
              <Input
                id="email"
                data-testid="login-email"
                v-model="email"
                type="email"
                placeholder="m@example.com"
                required
                :disabled="isLoading || !isHydrated"
              />
            </div>
            <div class="grid gap-2">
              <div class="flex items-center">
                <Label for="password">Password</Label>
                <NuxtLink
                  to="/forgot-password"
                  class="ml-auto text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  Forgot your password?
                </NuxtLink>
              </div>
              <Input
                id="password"
                data-testid="login-password"
                v-model="password"
                type="password"
                required
                :disabled="isLoading || !isHydrated"
              />
            </div>
            <Button data-testid="login-submit" type="submit" class="w-full" :disabled="isLoading || !isHydrated">
              {{ isLoading ? 'Signing in...' : 'Sign in' }}
            </Button>
          </div>
        </form>

        <!-- Magic Link Form -->
        <form v-else @submit.prevent="handleMagicLink">
          <div class="grid gap-4">
            <div v-if="magicLinkSent" class="rounded-md bg-muted/60 p-4 text-center">
              <Icon name="lucide:mail-check" class="mx-auto mb-2 h-6 w-6 text-muted-foreground" />
              <p class="text-sm font-medium">Check your email</p>
              <p class="mt-1 text-xs text-muted-foreground">
                We sent a sign-in link to <strong>{{ email }}</strong
                >. Click the link in the email to sign in.
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="mt-3"
                :disabled="isLoading"
                @click="magicLinkSent = false"
              >
                Use a different email
              </Button>
            </div>
            <template v-else>
              <div class="grid gap-2">
                <Label for="magic-email">Email</Label>
                <Input
                  id="magic-email"
                  v-model="email"
                  type="email"
                  placeholder="m@example.com"
                  required
                  :disabled="isLoading || !isHydrated"
                />
              </div>
              <Button type="submit" class="w-full" :disabled="isLoading || !isHydrated">
                <Icon name="lucide:wand-sparkles" class="w-4 h-4" />
                {{ isLoading ? 'Sending link...' : 'Send magic link' }}
              </Button>
            </template>
          </div>
        </form>

        <!-- Sign Up Link -->
        <div class="text-center text-sm">
          Don't have an account?
          <NuxtLink :to="signupLink" class="underline underline-offset-4"> Sign up </NuxtLink>
        </div>
      </div>

      <!-- Error Message -->
      <div
        v-if="error"
        data-testid="login-error"
        class="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
      >
        {{ error }}
      </div>
      <template #footer>
        <div class="text-muted-foreground text-center text-xs text-balance">
          By clicking continue, you agree to our
          <NuxtLink to="/terms" class="underline underline-offset-4 hover:text-primary">Terms of Service</NuxtLink>
          and
          <NuxtLink to="/privacy" class="underline underline-offset-4 hover:text-primary">Privacy Policy</NuxtLink>.
        </div>
      </template>
    </AuthCard>
  </NuxtLayout>
</template>

<script>
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { forgetReminderTimeZone } from '~/lib/task-time-zone'
import { forgetNavPreferences } from '~/lib/nav-preferences-client'
import { authClient } from '~/lib/auth-client'
import { getShellInfo, isNativeApp } from '~/lib/native-app'
import { startNativeSignIn } from '~/lib/native-sign-in'
import { resolvePostAuthRedirectTarget, resolveSafeRedirectTarget } from '~/lib/auth-redirect'

export default {
  name: 'LoginPage',
  data() {
    return {
      email: '',
      password: '',
      isLoading: false,
      error: '',
      loginMethod: 'password',
      magicLinkSent: false,
      // Set after mount: the server render cannot know it runs in the native app.
      inApp: false,
      opensLinks: false,
      // False until Vue has hydrated. The submit buttons are `type="submit"`
      // inside a `@submit.prevent` form, so a click landing before hydration
      // performs a NATIVE form submission: the page reloads to `/login?`, the
      // typed credentials are silently discarded, no request is made and no
      // error is shown. Gating the button on this closes that window - and
      // because automation waits for a control to be enabled, it also makes
      // scripted sign-in deterministic instead of a race.
      isHydrated: false,
      requestedRedirect: null,
    }
  },
  computed: {
    signupLink() {
      const redirect = this.$route.query.redirect
      return redirect ? `/signup?redirect=${encodeURIComponent(redirect)}` : '/signup'
    },
  },
  created() {
    useHead({ title: 'Log in' })
  },
  mounted() {
    this.isHydrated = true
    this.inApp = isNativeApp()
    if (this.inApp) {
      getShellInfo()
        .then((info) => {
          this.opensLinks = Boolean(info.opensLinks)
        })
        .catch(() => {})
    }
    if (this.$route.query.appSignIn === 'failed') {
      this.error = 'Could not finish signing in with GitHub. Try again.'
    }
    const redirect = this.$route.query.redirect
    if (typeof redirect === 'string' && redirect) {
      this.requestedRedirect = redirect
      sessionStorage.setItem('veerify:post-auth-redirect', redirect)
      return
    }

    this.requestedRedirect = sessionStorage.getItem('veerify:post-auth-redirect')
  },
  methods: {
    async resolveRedirectTarget(rawRedirect, fallback = '/dashboard') {
      return resolveSafeRedirectTarget(rawRedirect, fallback)
    },

    async resolvePostAuthTarget(rawRedirect, fallback = '/dashboard') {
      return resolvePostAuthRedirectTarget(rawRedirect, fallback)
    },

    async handleSubmit() {
      if (!this.email || !this.password) {
        this.error = 'Please enter both email and password'
        return
      }

      this.isLoading = true
      this.error = ''
      const requestedRedirect = this.requestedRedirect || this.$route.query.redirect

      try {
        const result = await authClient.signIn.email({
          email: this.email,
          password: this.password,
        })

        if (result.error) {
          this.error = result.error.message || 'Sign in failed'
        } else {
          $fetch('/api/auth/merge-anonymous', { method: 'POST' }).catch(() => {})
          const target = await this.resolvePostAuthTarget(requestedRedirect, '/dashboard')
          sessionStorage.removeItem('veerify:post-auth-redirect')
          // Hard reload when adding an account to clear all in-memory session caches
          if (this.$route.query.addAccount === 'true') {
            window.location.href = target
          } else if (target.startsWith('http://') || target.startsWith('https://')) {
            window.location.href = target
          } else {
            // A different user may have been signed in on this tab before
            clearDashboardBootstrapCache()
            forgetReminderTimeZone()
            forgetNavPreferences()
            await navigateTo(target)
          }
        }
      } catch (err) {
        this.error = 'An unexpected error occurred'
        console.error('Sign in error:', err)
      } finally {
        this.isLoading = false
      }
    },

    async handleMagicLink() {
      if (!this.email) {
        this.error = 'Please enter your email'
        return
      }

      this.isLoading = true
      this.error = ''

      try {
        const callbackURL = await this.resolvePostAuthTarget(this.$route.query.redirect, '/dashboard')

        const result = await authClient.signIn.magicLink({
          email: this.email,
          callbackURL,
        })

        if (result.error) {
          this.error = result.error.message || 'Failed to send magic link'
        } else {
          this.magicLinkSent = true
        }
      } catch (err) {
        this.error = 'An unexpected error occurred'
        console.error('Magic link error:', err)
      } finally {
        this.isLoading = false
      }
    },

    async handleGitHubSignIn() {
      // In the app the browser signs in (lib/native-sign-in.ts). The page stays usable while its tab is open.
      if (isNativeApp()) {
        this.error = ''
        startNativeSignIn(this.requestedRedirect || '/dashboard').catch((err) => {
          this.error = 'GitHub sign in failed'
          console.error('GitHub sign in error:', err)
        })
        return
      }

      this.isLoading = true
      this.error = ''

      try {
        const callbackURL = await this.resolvePostAuthTarget(this.$route.query.redirect, '/dashboard')
        await authClient.signIn.social({
          provider: 'github',
          callbackURL,
        })
      } catch (err) {
        this.error = 'GitHub sign in failed'
        console.error('GitHub sign in error:', err)
        this.isLoading = false
      }
    },
  },
}
</script>
