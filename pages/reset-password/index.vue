<template>
  <NuxtLayout name="clean">
    <AuthCard title="Choose a new password" :description="description">
      <div v-if="invalidLink" class="grid gap-4" data-testid="reset-password-invalid">
        <p class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          This link has expired or was already used. Ask for a new one.
        </p>
        <Button as-child class="w-full">
          <NuxtLink to="/forgot-password">Send a new link</NuxtLink>
        </Button>
      </div>

      <div v-else-if="done" class="grid gap-4" data-testid="reset-password-done">
        <p class="rounded-md bg-primary/10 px-3 py-2 text-sm text-foreground">
          Your password is set. You can sign in with your email and this password.
        </p>
        <Button as-child class="w-full">
          <NuxtLink to="/login">Sign in</NuxtLink>
        </Button>
      </div>

      <form v-else data-testid="reset-password-form" @submit.prevent="handleSubmit">
        <div class="grid gap-4">
          <div class="grid gap-2">
            <Label for="new-password">New password</Label>
            <Input
              id="new-password"
              v-model="password"
              type="password"
              autocomplete="new-password"
              required
              :disabled="isLoading || !isHydrated"
            />
          </div>
          <div class="grid gap-2">
            <Label for="confirm-password">Confirm new password</Label>
            <Input
              id="confirm-password"
              v-model="confirmPassword"
              type="password"
              autocomplete="new-password"
              required
              :disabled="isLoading || !isHydrated"
            />
          </div>
          <Button type="submit" class="w-full" :disabled="isLoading || !isHydrated">
            {{ isLoading ? 'Saving...' : 'Set password' }}
          </Button>
        </div>
        <div v-if="error" class="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {{ error }}
        </div>
      </form>

      <div class="mt-5 text-center text-sm">
        <NuxtLink to="/login" class="underline underline-offset-4">Back to sign in</NuxtLink>
      </div>
    </AuthCard>
  </NuxtLayout>
</template>

<script>
import { authClient } from '~/lib/auth-client'

const MIN_LENGTH = 8

/**
 * Where password reset emails land (`redirectTo: '/reset-password'`): better-auth checks the token and comes back
 * here with `?token=` or `?error=INVALID_TOKEN`. Also how someone who signed up with GitHub adds a password (Settings
 * → Integrations / Security send this same email): better-auth then creates their password login.
 */
export default {
  name: 'ResetPasswordPage',
  data() {
    return {
      password: '',
      confirmPassword: '',
      isLoading: false,
      error: '',
      done: false,
      // See pages/login/index.vue: a click before hydration submits the form natively.
      isHydrated: false,
    }
  },
  computed: {
    token() {
      const token = this.$route.query.token
      return typeof token === 'string' ? token : ''
    },
    invalidLink() {
      return !this.done && (!this.token || Boolean(this.$route.query.error))
    },
    description() {
      return this.invalidLink || this.done ? '' : `At least ${MIN_LENGTH} characters.`
    },
  },
  created() {
    useHead({ title: 'Choose a new password' })
  },
  mounted() {
    this.isHydrated = true
  },
  methods: {
    async handleSubmit() {
      this.error = ''
      if (this.password.length < MIN_LENGTH) {
        this.error = `Use at least ${MIN_LENGTH} characters.`
        return
      }
      if (this.password !== this.confirmPassword) {
        this.error = 'The passwords do not match.'
        return
      }
      this.isLoading = true
      try {
        const result = await authClient.resetPassword({ newPassword: this.password, token: this.token })
        if (result?.error) {
          this.error =
            result.error.code === 'INVALID_TOKEN'
              ? 'This link has expired or was already used. Ask for a new one.'
              : result.error.message || 'Could not set the password.'
          return
        }
        this.done = true
        this.password = ''
        this.confirmPassword = ''
      } catch {
        this.error = 'Could not set the password. Try again.'
      } finally {
        this.isLoading = false
      }
    },
  },
}
</script>
