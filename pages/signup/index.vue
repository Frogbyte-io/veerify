<template>
  <NuxtLayout name="clean">
    <AuthCard title="Create your account" description="Sign up to get started with your account">
      <form @submit.prevent="handleSubmit">
        <div class="grid gap-5">
          <!-- Social Sign Up Buttons -->
          <div class="flex flex-col gap-3">
            <AuthGithubButton :disabled="isLoading" @click="handleGitHubSignUp" />
          </div>

          <!-- Divider -->
          <div
            class="after:border-border relative text-center text-[13px] after:absolute after:inset-0 after:top-1/2 after:z-0 after:flex after:items-center after:border-t"
          >
            <span class="bg-card text-muted-foreground relative z-10 px-2"> Or continue with email </span>
          </div>

          <!-- Email/Password Form -->
          <div class="grid gap-4">
            <div class="grid gap-2">
              <Label for="name">Full Name</Label>
              <Input
                id="name"
                v-model="name"
                type="text"
                placeholder="John Doe"
                required
                :disabled="isLoading || !isHydrated"
              />
            </div>
            <div class="grid gap-2">
              <Label for="email">Email</Label>
              <Input
                id="email"
                v-model="email"
                type="email"
                placeholder="m@example.com"
                required
                :disabled="isLoading || !isHydrated"
              />
            </div>
            <div class="grid gap-2">
              <Label for="password">Password</Label>
              <Input
                id="password"
                v-model="password"
                type="password"
                placeholder="Create a strong password"
                required
                :disabled="isLoading || !isHydrated"
              />
            </div>
            <Button type="submit" class="w-full" :disabled="isLoading || !isHydrated">
              {{ isLoading ? 'Creating account...' : 'Create account' }}
            </Button>
          </div>

          <!-- Sign In Link -->
          <div class="text-center text-sm">
            Already have an account?
            <NuxtLink :to="loginLink" class="underline underline-offset-4"> Sign in </NuxtLink>
          </div>
        </div>
      </form>

      <!-- Error Message -->
      <div v-if="error" class="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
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
import { isNativeApp } from '~/lib/native-app'
import { startNativeSignIn } from '~/lib/native-sign-in'
import { resolvePostAuthRedirectTarget, resolveSafeRedirectTarget } from '~/lib/auth-redirect'

export default {
  name: 'SignUpPage',
  data() {
    return {
      name: '',
      email: '',
      password: '',
      isLoading: false,
      error: '',
      // See the note in pages/login/index.vue: a click before hydration
      // triggers a native form submit that silently reloads the page and
      // discards what was typed.
      isHydrated: false,
    }
  },
  created() {
    useHead({ title: 'Sign up' })
  },
  mounted() {
    this.isHydrated = true
  },
  computed: {
    loginLink() {
      const redirect = this.$route.query.redirect
      return redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login'
    },
  },
  methods: {
    async resolveRedirectTarget(rawRedirect, fallback = '/dashboard') {
      return resolveSafeRedirectTarget(rawRedirect, fallback)
    },

    async resolvePostAuthTarget(rawRedirect, fallback = '/dashboard') {
      return resolvePostAuthRedirectTarget(rawRedirect, fallback)
    },

    async handleSubmit() {
      if (!this.name || !this.email || !this.password) {
        this.error = 'Please fill in all fields'
        return
      }

      if (this.password.length < 6) {
        this.error = 'Password must be at least 6 characters long'
        return
      }

      this.isLoading = true
      this.error = ''

      try {
        const result = await authClient.signUp.email({
          email: this.email,
          password: this.password,
          name: this.name,
        })

        if (result.error) {
          this.error = result.error.message || 'Sign up failed'
        } else {
          $fetch('/api/auth/merge-anonymous', { method: 'POST' }).catch(() => {})
          const target = await this.resolvePostAuthTarget(this.$route.query.redirect, '/dashboard')
          if (target.startsWith('http://') || target.startsWith('https://')) {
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
        console.error('Sign up error:', err)
      } finally {
        this.isLoading = false
      }
    },

    async handleGitHubSignUp() {
      // In the app the browser signs in (lib/native-sign-in.ts). The page stays usable while its tab is open.
      if (isNativeApp()) {
        this.error = ''
        const redirect = this.$route.query.redirect
        startNativeSignIn(typeof redirect === 'string' ? redirect : '/dashboard').catch((err) => {
          this.error = 'GitHub sign up failed'
          console.error('GitHub sign up error:', err)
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
        this.error = 'GitHub sign up failed'
        console.error('GitHub sign up error:', err)
        this.isLoading = false
      }
    },
  },
}
</script>
