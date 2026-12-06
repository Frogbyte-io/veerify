<template>
  <div
    v-if="showNudge"
    class="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-foreground"
  >
    <Icon name="lucide:mail-warning" class="h-4 w-4 shrink-0 text-warning" />
    <span class="flex-1">
      Please verify your email address
      <span class="font-medium">{{ userEmail }}</span>
      to access all features.
    </span>
    <span v-if="successMessage" class="font-medium text-success">
      {{ successMessage }}
    </span>
    <span v-else-if="errorMessage" class="font-medium text-destructive">
      {{ errorMessage }}
    </span>
    <Button
      v-if="!successMessage"
      variant="outline"
      size="sm"
      :disabled="isSending"
      class="shrink-0"
      @click="resendVerification"
    >
      <Icon v-if="isSending" name="lucide:loader-circle" class="h-3 w-3 animate-spin" />
      {{ isSending ? 'Sending…' : 'Resend email' }}
    </Button>
    <button
      class="ml-1 shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
      aria-label="Dismiss"
      @click="dismiss"
    >
      <Icon name="lucide:x" class="h-4 w-4" />
    </button>
  </div>
</template>

<script>
import { authClient } from '~/lib/auth-client'
import { fetchDashboardBootstrap, getCachedDashboardBootstrap } from '~/lib/dashboard-bootstrap-client'

export default {
  name: 'EmailVerificationNudge',

  data() {
    return {
      session: null,
      isPending: true,
      dismissed: false,
      isSending: false,
      successMessage: '',
      errorMessage: '',
    }
  },

  computed: {
    userEmail() {
      return this.session?.user?.email || ''
    },

    emailVerified() {
      return this.session?.user?.emailVerified ?? true
    },

    showNudge() {
      return !this.isPending && !this.dismissed && !this.emailVerified
    },
  },

  async mounted() {
    if (import.meta.client) {
      try {
        const bootstrap = getCachedDashboardBootstrap() || (await fetchDashboardBootstrap())
        this.session = bootstrap?.session || null
        this.isPending = false
      } catch {
        this.isPending = false
      }
    }
  },

  methods: {
    dismiss() {
      this.dismissed = true
    },

    async resendVerification() {
      if (!this.userEmail || this.isSending) return

      this.isSending = true
      this.errorMessage = ''
      this.successMessage = ''

      try {
        await authClient.sendVerificationEmail({
          email: this.userEmail,
          callbackURL: '/dashboard',
        })
        this.successMessage = 'Verification email sent!'
      } catch {
        this.errorMessage = 'Failed to send. Please try again.'
      } finally {
        this.isSending = false
      }
    },
  },
}
</script>
