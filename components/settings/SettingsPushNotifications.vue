<template>
  <SettingsSection
    data-testid="push-settings"
    title="Push notifications"
    description="Get notified on your phone or computer about inbox conversations, feedback and comments, even when Veerify isn't open."
  >
    <div class="p-4">
      <div v-if="isLoading" class="flex items-center justify-between gap-3">
        <div class="flex items-start gap-3">
          <Skeleton class="h-4 w-4" />
          <div class="space-y-1.5">
            <Skeleton class="h-4 w-24" />
            <Skeleton class="h-3 w-56" />
          </div>
        </div>
        <Skeleton class="h-7 w-40" />
      </div>

      <div v-else-if="loadError" class="py-2 text-center">
        <p class="text-sm text-destructive mb-2">Failed to load push settings</p>
        <Button variant="outline" size="sm" @click="load">Retry</Button>
      </div>

      <p v-else-if="inApp && !pushAvailable" class="text-sm text-muted-foreground">
        This build of the app has no push notifications.
      </p>

      <p v-else-if="inApp && !serverEnabled" class="text-sm text-muted-foreground">
        Push notifications aren't set up on this Veerify server yet. An administrator needs to set
        <code class="text-xs">FCM_PROJECT_ID</code>, <code class="text-xs">FCM_CLIENT_EMAIL</code> and
        <code class="text-xs">FCM_PRIVATE_KEY</code>.
      </p>

      <p v-else-if="!serverEnabled" class="text-sm text-muted-foreground">
        Push notifications aren't set up on this Veerify server yet. An administrator needs to set
        <code class="text-xs">VAPID_PUBLIC_KEY</code> and <code class="text-xs">VAPID_PRIVATE_KEY</code>.
      </p>

      <div v-else-if="support === 'needs-install'" class="space-y-2 text-sm">
        <p class="font-medium">Add Veerify to your Home Screen first</p>
        <p class="text-muted-foreground">
          On iPhone and iPad, notifications only work from the installed app (iOS 16.4 or later):
        </p>
        <ol class="list-decimal pl-5 space-y-1 text-muted-foreground">
          <li>
            Tap <Icon name="lucide:share" class="inline h-4 w-4 align-text-bottom" /> <strong>Share</strong> in Safari.
          </li>
          <li>Choose <strong>Add to Home Screen</strong>.</li>
          <li>Open Veerify from your Home Screen and come back to this page.</li>
        </ol>
      </div>

      <p v-else-if="support === 'unsupported'" class="text-sm text-muted-foreground">
        This browser doesn't support push notifications. Try Chrome, Edge, Firefox or Safari.
      </p>

      <div v-else class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <Icon
              :name="subscribed ? 'lucide:bell-ring' : 'lucide:bell-off'"
              :class="['mt-0.5 h-4 w-4 shrink-0', subscribed ? 'text-primary' : 'text-muted-foreground']"
            />
            <div>
              <p class="text-sm font-medium">This device</p>
              <p class="text-[13px] text-muted-foreground" data-testid="push-status">{{ statusText }}</p>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <template v-if="subscribed">
              <Button variant="outline" size="sm" :disabled="isBusy" @click="sendTest">
                <Icon name="lucide:send" class="h-4 w-4" />
                Send test
              </Button>
              <Button variant="ghost" size="sm" :disabled="isBusy" @click="disable">Turn off</Button>
            </template>
            <Button
              v-else
              size="sm"
              :disabled="isBusy || (!inApp && permission === 'denied')"
              data-testid="push-enable"
              @click="enable"
            >
              <Icon name="lucide:bell" class="h-4 w-4" />
              Enable on this device
            </Button>
          </div>
        </div>
        <p v-if="actionError" class="text-sm text-destructive">{{ actionError }}</p>
      </div>
    </div>

    <div v-if="!isLoading && !inApp && canInstall" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p class="text-[13px] text-muted-foreground">
        Install Veerify as an app for quick access from your dock or home screen.
      </p>
      <Button variant="outline" size="sm" @click="install">
        <Icon name="lucide:download" class="h-4 w-4" />
        Install app
      </Button>
    </div>
  </SettingsSection>
</template>

<script>
import { toast } from 'vue-sonner'
import {
  currentSubscription,
  disablePush,
  enablePush,
  pushPermission,
  pushSupport,
  registerSubscription,
  subscriptionMatchesKey,
} from '~/lib/push-client'
import {
  disableNativePush,
  enableNativePush,
  getShellInfo,
  isNativeApp,
  nativePushPermission,
  nativePushToken,
  syncNativePush,
} from '~/lib/native-app'
import { promptInstall, pwaInstall } from '~/lib/pwa-events'

export default {
  name: 'SettingsPushNotifications',
  props: {
    // The account-wide push switch from the preferences below; shown in the status line.
    pushPreferenceOn: { type: Boolean, default: true },
  },
  data() {
    return {
      isLoading: true,
      loadError: false,
      isBusy: false,
      actionError: '',
      serverEnabled: false,
      // Inside the native app the same row drives FCM instead of Web Push.
      inApp: false,
      pushAvailable: false,
      publicKey: null,
      support: 'unsupported',
      permission: 'default',
      subscribed: false,
      endpoint: null,
    }
  },
  computed: {
    canInstall() {
      return Boolean(pwaInstall.prompt) && !pwaInstall.installed
    },
    statusText() {
      if (this.subscribed) {
        return this.pushPreferenceOn
          ? 'Push notifications are on for this device.'
          : 'This device is registered, but push is switched off for your account below.'
      }
      if (this.permission === 'denied') {
        if (this.inApp) return 'Notifications are blocked. Allow them for Veerify in Android settings, then try again.'
        return 'Notifications are blocked. Allow them for this site in your browser or system settings, then reload.'
      }
      return 'Push notifications are off for this device.'
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.isLoading = true
      this.loadError = false
      try {
        const res = await $fetch('/api/push/config')
        this.inApp = isNativeApp()
        if (this.inApp) {
          await this.loadNative(Boolean(res.data?.native?.android))
          return
        }
        this.serverEnabled = Boolean(res.data?.enabled)
        this.publicKey = res.data?.publicKey || null
        this.support = pushSupport()
        this.permission = pushPermission()
        if (this.serverEnabled && this.support === 'supported') {
          const subscription = await currentSubscription()
          // Only "on" once the server has the device: re-registering keeps the row in step if it was
          // pruned or another account used the device. A subscription from a rotated key shows Enable.
          if (subscription && this.permission === 'granted' && subscriptionMatchesKey(subscription, this.publicKey)) {
            this.subscribed = await registerSubscription(subscription).then(
              () => true,
              () => false
            )
            this.endpoint = this.subscribed ? subscription.endpoint : null
          }
        }
      } catch {
        this.loadError = true
      } finally {
        this.isLoading = false
      }
    },
    async loadNative(serverEnabled) {
      this.serverEnabled = serverEnabled
      this.support = 'supported'
      this.pushAvailable = Boolean((await getShellInfo()).pushAvailable)
      if (!this.pushAvailable || !serverEnabled) return
      this.permission = await nativePushPermission()
      // As on the web, only "on" once the server has the device.
      this.subscribed = await syncNativePush({ ask: false }).catch(() => false)
    },
    async enable() {
      this.isBusy = true
      this.actionError = ''
      try {
        if (this.inApp) {
          await enableNativePush()
          this.subscribed = true
        } else {
          const subscription = await enablePush(this.publicKey)
          this.subscribed = true
          this.endpoint = subscription.endpoint
        }
        toast.success('Push notifications enabled')
      } catch (error) {
        this.actionError = error?.data?.statusMessage || error?.message || 'Could not enable push notifications.'
      } finally {
        this.permission = this.inApp ? await nativePushPermission().catch(() => 'default') : pushPermission()
        this.isBusy = false
      }
    },
    async disable() {
      this.isBusy = true
      this.actionError = ''
      try {
        if (this.inApp) await disableNativePush()
        else await disablePush()
        this.subscribed = false
        this.endpoint = null
      } catch {
        this.actionError = 'Could not turn off push notifications. Try again.'
      } finally {
        this.isBusy = false
      }
    },
    async sendTest() {
      this.isBusy = true
      this.actionError = ''
      try {
        const body = this.inApp ? { deviceToken: nativePushToken() } : { endpoint: this.endpoint }
        const res = await $fetch('/api/push/test', { method: 'POST', body })
        if (res.data?.sent > 0) toast.success('Test notification sent')
        else this.actionError = 'This device did not accept the notification. Turn push off and on again.'
      } catch {
        this.actionError = 'Could not send a test notification.'
      } finally {
        this.isBusy = false
      }
    },
    async install() {
      await promptInstall()
    },
  },
}
</script>
