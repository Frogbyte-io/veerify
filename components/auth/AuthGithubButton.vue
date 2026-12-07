<template>
  <div class="space-y-1" data-testid="auth-github">
    <Button
      type="button"
      variant="outline"
      class="w-full"
      :disabled="disabled || !available"
      data-testid="auth-github-button"
      @click="$emit('click')"
    >
      <Icon name="lucide:github" class="w-4 h-4 mr-2" />
      {{ label }}
    </Button>
    <p
      v-if="checked && !available"
      class="text-center text-xs text-muted-foreground"
      data-testid="auth-github-unavailable"
    >
      GitHub sign-in isn't available on this server.
    </p>
  </div>
</template>

<script>
/**
 * "Continue with GitHub" on the login and signup pages. Disabled, with a note, when the server has no GitHub App set up
 * (`GET /api/public/auth/providers`); disabled while that is being checked.
 */
export default {
  name: 'AuthGithubButton',

  props: {
    label: { type: String, default: 'Continue with GitHub' },
    disabled: { type: Boolean, default: false },
  },

  emits: ['click'],

  data() {
    return { checked: false, available: false }
  },

  async mounted() {
    try {
      const response = await $fetch('/api/public/auth/providers')
      this.available = Boolean(response?.data?.github)
    } catch {
      // Unknown: leave the button usable; a failed sign-in reports its own error.
      this.available = true
    } finally {
      this.checked = true
    }
  },
}
</script>
