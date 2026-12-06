<template>
  <section
    v-if="lists.length"
    class="mx-auto mt-12 w-full max-w-xl rounded-xl border bg-card p-5"
    data-testid="public-newsletter-signup"
  >
    <div v-if="done" class="space-y-1 text-center" role="status">
      <Icon name="lucide:mail-check" class="mx-auto h-6 w-6" :style="{ color: accentColor }" />
      <p class="font-medium">Check your inbox</p>
      <p class="text-sm text-muted-foreground">
        We sent you an email. Click the link in it to confirm your subscription.
      </p>
    </div>

    <form v-else class="space-y-3" @submit.prevent="submit">
      <div>
        <h2 class="font-medium">Get updates by email</h2>
        <p v-if="lists.length === 1 && lists[0].description" class="text-sm text-muted-foreground">
          {{ lists[0].description }}
        </p>
      </div>

      <div class="flex flex-col gap-2 sm:flex-row">
        <Input
          v-model="email"
          type="email"
          required
          autocomplete="email"
          placeholder="you@example.com"
          aria-label="Email address"
          class="flex-1"
        />
        <!-- Honeypot: hidden from people, filled by bots. -->
        <input
          v-model="honeypot"
          type="text"
          name="_hp"
          tabindex="-1"
          autocomplete="off"
          class="hidden"
          aria-hidden="true"
        />
        <Button type="submit" :disabled="isSending" :style="{ backgroundColor: accentColor }" class="text-white">
          <Icon v-if="isSending" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Subscribe
        </Button>
      </div>

      <!-- One unticked checkbox per list, carrying that list's own wording: ticking it is the consent. -->
      <div class="space-y-2">
        <label
          v-for="list in lists"
          :key="list.id"
          class="flex items-start gap-2 text-sm"
          data-testid="public-newsletter-list"
        >
          <input
            v-model="selected"
            type="checkbox"
            :value="list.id"
            :required="lists.length === 1"
            class="mt-0.5 h-4 w-4 rounded border-input"
          />
          <span>
            <span v-if="lists.length > 1" class="block">{{ list.name }}</span>
            <span v-if="lists.length > 1 && list.description" class="block text-xs text-muted-foreground">{{
              list.description
            }}</span>
            <span class="block text-xs text-muted-foreground">{{ list.consentText }}</span>
          </span>
        </label>
      </div>

      <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
    </form>
  </section>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { publicApiBase } from '~/lib/public-cache'

/**
 * Newsletter signup on the public project site, shown when the project has lists offered there.
 * Consent is one unticked checkbox per list carrying that list's own wording (design §4: granular, unbundled);
 * the version shown is sent along, and the person always confirms by email.
 */
export default {
  name: 'PublicNewsletterSignup',
  props: {
    orgSlug: { type: String, required: true },
    projectSlug: { type: String, required: true },
    accentColor: { type: String, default: '#6366f1' },
  },
  data() {
    return {
      lists: [],
      selected: [],
      email: '',
      honeypot: '',
      isSending: false,
      error: '',
      done: false,
    }
  },
  mounted() {
    this.loadLists()
  },
  methods: {
    async loadLists() {
      // Optional: when the lists cannot load, the box stays hidden and the rest of the page is unaffected.
      try {
        const response = await $fetch(`${publicApiBase(this.orgSlug, this.projectSlug)}/newsletter`)
        this.lists = response?.data?.lists || []
      } catch {
        this.lists = []
      }
      const ids = new Set(this.lists.map((list) => list.id))
      this.selected = this.selected.filter((id) => ids.has(id))
    },
    async submit() {
      this.error = ''
      if (!this.selected.length) {
        this.error = this.lists.length === 1 ? 'Tick the box to subscribe.' : 'Choose at least one newsletter.'
        return
      }
      this.isSending = true
      try {
        await $fetch(`${publicApiBase(this.orgSlug, this.projectSlug)}/newsletter/subscribe`, {
          method: 'POST',
          body: {
            email: this.email.trim(),
            lists: this.selected,
            consent: true,
            consentVersions: Object.fromEntries(
              this.lists
                .filter((list) => this.selected.includes(list.id))
                .map((list) => [list.id, list.consentTextVersion])
            ),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
            locale: navigator.language || null,
            pageUrl: window.location.href.slice(0, 2048),
            _hp: this.honeypot,
          },
        })
        this.done = true
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not subscribe. Check the address and try again.')
        if (err?.statusCode === 409 || err?.response?.status === 409) {
          // The wording changed: show the new text and let the person tick again.
          this.selected = []
          await this.loadLists()
        }
      } finally {
        this.isSending = false
      }
    },
  },
}
</script>
