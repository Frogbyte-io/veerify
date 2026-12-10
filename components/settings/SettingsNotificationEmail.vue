<template>
  <SettingsRow
    label="Send emails to"
    description="Notification emails are collected for 10 minutes and sent as one message"
    stack
    data-testid="pref-notification-email"
  >
    <template #below>
      <div v-if="isLoading" class="mt-2 space-y-2">
        <Skeleton class="h-4 w-48" />
      </div>
      <div v-else-if="loadError" class="mt-2 flex items-center gap-2 text-xs text-destructive">
        Could not load the address
        <Button variant="outline" size="sm" @click="load">Retry</Button>
      </div>
      <div v-else class="mt-2 space-y-2">
        <p v-if="!editing && !state.pendingAddress" class="text-sm" data-testid="pref-notification-email-current">
          <template v-if="state.deliverTo">
            <span class="font-medium">{{ state.deliverTo }}</span>
            <span v-if="!state.address" class="text-muted-foreground"> (your account email)</span>
          </template>
          <span v-else class="text-destructive">
            Your account email is not verified yet. Verify it or use another address to get emails.
          </span>
        </p>

        <form
          v-if="editing && !state.pendingAddress"
          class="flex flex-wrap items-center gap-2"
          @submit.prevent="requestCode"
        >
          <Input
            v-model="draft"
            type="email"
            required
            autocomplete="email"
            placeholder="name@example.com"
            class="h-8 w-64 max-w-full"
            aria-label="Notification email address"
            data-testid="pref-notification-email-input"
          />
          <Button type="submit" size="sm" :disabled="busy || !draft.trim()" data-testid="pref-notification-email-send">
            {{ isAccountEmail ? 'Use this address' : 'Send code' }}
          </Button>
          <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="cancelEdit">Cancel</Button>
        </form>

        <form v-if="state.pendingAddress" class="space-y-2" @submit.prevent="confirmCode">
          <p class="text-xs text-muted-foreground">
            We sent a 6-digit code to <span class="font-medium text-foreground">{{ state.pendingAddress }}</span
            >. Emails keep going to {{ state.deliverTo || 'nowhere' }} until you enter it.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <Input
              v-model="code"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              placeholder="123456"
              class="h-8 w-28"
              aria-label="Code"
              data-testid="pref-notification-email-code"
            />
            <Button
              type="submit"
              size="sm"
              :disabled="busy || code.trim().length !== 6"
              data-testid="pref-notification-email-confirm"
            >
              Confirm
            </Button>
            <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="resend">Resend</Button>
            <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="reset(true)">Cancel</Button>
          </div>
        </form>

        <div v-if="!editing && !state.pendingAddress" class="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" data-testid="pref-notification-email-change" @click="startEdit">
            Use another address
          </Button>
          <Button v-if="state.address" variant="ghost" size="sm" :disabled="busy" @click="reset(false)">
            Use my account email
          </Button>
        </div>
        <p v-if="message" class="text-xs" :class="messageIsError ? 'text-destructive' : 'text-muted-foreground'">
          {{ message }}
        </p>
      </div>
    </template>
  </SettingsRow>
</template>

<script>
function errorText(error, fallback) {
  return error?.data?.statusMessage || error?.statusMessage || fallback
}

/** Where notification emails go: the account email, or another address confirmed with a mailed code. */
export default {
  name: 'SettingsNotificationEmail',
  data() {
    return {
      isLoading: true,
      loadError: false,
      busy: false,
      editing: false,
      draft: '',
      code: '',
      message: '',
      messageIsError: false,
      state: { accountEmail: '', accountEmailVerified: false, address: null, pendingAddress: null, deliverTo: null },
    }
  },
  computed: {
    isAccountEmail() {
      return this.draft.trim().toLowerCase() === (this.state.accountEmail || '').toLowerCase()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    say(text, isError = false) {
      this.message = text
      this.messageIsError = isError
    },
    async load() {
      this.isLoading = true
      this.loadError = false
      try {
        const res = await $fetch('/api/notifications/email')
        this.state = res.data
      } catch {
        this.loadError = true
      } finally {
        this.isLoading = false
      }
    },
    startEdit() {
      this.draft = ''
      this.editing = true
      this.say('')
    },
    cancelEdit() {
      this.editing = false
      this.say('')
    },
    async send(address) {
      this.busy = true
      this.say('')
      try {
        const res = await $fetch('/api/notifications/email', { method: 'POST', body: { email: address } })
        const { status, ...state } = res.data
        this.state = state
        this.editing = false
        this.code = ''
        this.say(status === 'account' && state.deliverTo ? 'Emails go to your account email.' : '')
      } catch (error) {
        this.say(errorText(error, 'The address could not be saved.'), true)
      } finally {
        this.busy = false
      }
    },
    requestCode() {
      return this.send(this.draft.trim())
    },
    resend() {
      return this.send(this.state.pendingAddress)
    },
    async confirmCode() {
      this.busy = true
      this.say('')
      try {
        const res = await $fetch('/api/notifications/email/confirm', { method: 'POST', body: { code: this.code } })
        this.state = res.data
        this.code = ''
        this.say('Address confirmed.')
      } catch (error) {
        this.say(errorText(error, 'The code could not be checked.'), true)
      } finally {
        this.busy = false
      }
    },
    /** `pendingOnly`: drop the address waiting for its code and keep the confirmed one. */
    async reset(pendingOnly) {
      this.busy = true
      this.say('')
      try {
        const res = await $fetch('/api/notifications/email', {
          method: 'DELETE',
          query: pendingOnly ? { pending: 'true' } : undefined,
        })
        this.state = res.data
        this.code = ''
      } catch (error) {
        this.say(errorText(error, 'The address could not be changed.'), true)
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
