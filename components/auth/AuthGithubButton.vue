<template>
  <div class="space-y-1" data-testid="auth-github">
    <Button
      type="button"
      variant="outline"
      class="w-full"
      :disabled="disabled || !available || (inApp && !appSignIn)"
      data-testid="auth-github-button"
      @click="$emit('click')"
    >
      <Icon name="lucide:github" class="w-4 h-4 mr-2" />
      {{ label }}
    </Button>
    <p
      v-if="inApp && checked && !appSignIn"
      class="text-center text-xs text-muted-foreground"
      data-testid="auth-github-in-app"
    >
      GitHub sign-in isn't available in the app yet. Use your email and password.
    </p>
    <p
      v-else-if="checked && !available"
      class="text-center text-xs text-muted-foreground"
      data-testid="auth-github-unavailable"
    >
      GitHub sign-in isn't available on this server.
    </p>
  </div>
</template>

<script>
import { isAndroidAppId } from '~/lib/android-app'
import { getShellInfo, isNativeApp } from '~/lib/native-app'

/**
 * "Continue with GitHub" on the login and signup pages. Enabled only once the server confirms GitHub sign-in works
 * (`GET /api/public/auth/providers`); disabled while that is checked, and disabled with a note when it is not set up or
 * the check fails. Inside the native app it needs a shell that can sign in through the browser (`signInScheme`);
 * the page then calls `startNativeSignIn` instead of starting OAuth in the WebView.
 */
export default {
  name: 'AuthGithubButton',

  props: {
    label: { type: String, default: 'Continue with GitHub' },
    disabled: { type: Boolean, default: false },
  },

  emits: ['click'],

  data() {
    return { checked: false, available: false, inApp: false, appSignIn: false }
  },

  async mounted() {
    // Decided after mount: the server render cannot know it runs in the app.
    this.inApp = isNativeApp()
    if (this.inApp) {
      const info = await getShellInfo().catch(() => null)
      this.appSignIn = isAndroidAppId(info?.signInScheme)
      if (!this.appSignIn) {
        this.checked = true
        return
      }
    }
    try {
      const response = await $fetch('/api/public/auth/providers')
      this.available = Boolean(response?.data?.github)
    } catch {
      // Unknown counts as unavailable: the button stays disabled until the server confirms GitHub sign-in works.
      this.available = false
    } finally {
      this.checked = true
    }
  },
}
</script>
