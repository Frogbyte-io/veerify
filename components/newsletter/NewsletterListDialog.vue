<template>
  <Dialog :open="open" @update:open="(value) => !value && close()">
    <DialogScrollContent class="sm:max-w-[560px]" data-testid="newsletter-list-dialog">
      <DialogHeader>
        <DialogTitle>{{ list ? 'Edit list' : 'New list' }}</DialogTitle>
        <DialogDescription
          >A list is what people subscribe to, like Product updates or a weekly digest.</DialogDescription
        >
      </DialogHeader>

      <form class="space-y-5" @submit.prevent="save">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="space-y-2">
            <Label for="newsletter-list-name">Name</Label>
            <Input id="newsletter-list-name" v-model="draft.name" required maxlength="80" @input="onNameInput" />
          </div>
          <div class="space-y-2">
            <Label for="newsletter-list-slug">Slug</Label>
            <Input
              id="newsletter-list-slug"
              v-model="draft.slug"
              class="font-mono"
              maxlength="60"
              @input="slugTouched = true"
            />
            <p class="text-xs text-muted-foreground">The server API names lists by slug.</p>
          </div>
        </div>

        <div class="space-y-2">
          <Label for="newsletter-list-description">Description (optional)</Label>
          <Textarea id="newsletter-list-description" v-model="draft.description" rows="2" maxlength="500" />
        </div>

        <div class="space-y-2">
          <Label for="newsletter-list-consent">Consent text</Label>
          <Textarea id="newsletter-list-consent" v-model="draft.consentText" rows="3" maxlength="1000" required />
          <p class="text-xs text-muted-foreground">
            Shown next to the signup checkbox and in the confirmation email. Say what you will send and that people can
            unsubscribe at any time. Every change is versioned; earlier consent keeps the wording it was given.
          </p>
        </div>

        <div v-if="products.length > 1" class="space-y-2">
          <p class="text-sm font-medium">Products (optional)</p>
          <div class="flex flex-wrap gap-3">
            <label v-for="item in products" :key="item.id" class="flex items-center gap-2 text-sm">
              <input v-model="draft.productIds" type="checkbox" :value="item.id" class="h-4 w-4 rounded border-input" />
              {{ item.name }}
            </label>
          </div>
        </div>

        <div class="space-y-3 rounded-lg border p-3">
          <div class="flex items-center gap-3">
            <Switch id="newsletter-list-public-site" v-model="draft.showOnPublicSite" />
            <Label for="newsletter-list-public-site">Offer on the public project site</Label>
          </div>
          <p v-if="!projectIsPublic" class="text-xs text-muted-foreground">
            The project is private, so the signup box only appears once the project is public.
          </p>
        </div>

        <div class="space-y-3 rounded-lg border p-3">
          <div class="flex items-center gap-3">
            <Switch id="newsletter-list-browser" v-model="draft.browserSignupsEnabled" />
            <Label for="newsletter-list-browser">Accept signups from your website</Label>
          </div>
          <p class="text-xs text-muted-foreground">
            For signup forms on your own site. Accepted only from the origins below, with a honeypot and rate limits.
            People always confirm by email.
          </p>
          <div>
            <Label for="newsletter-list-origins" class="text-xs">Allowed origins</Label>
            <Textarea
              id="newsletter-list-origins"
              v-model="draft.originsText"
              class="mt-1 font-mono text-xs"
              rows="3"
              placeholder="https://acme.com&#10;https://*.acme.com"
            />
            <p class="mt-1 text-xs text-muted-foreground">One per line, scheme and host only.</p>
          </div>
        </div>

        <div class="space-y-3 rounded-lg border p-3">
          <div class="flex items-center gap-3">
            <Switch id="newsletter-list-api-consent" v-model="draft.apiConsentAllowed" />
            <Label for="newsletter-list-api-consent">Let your server confirm consent without an email</Label>
          </div>
          <p class="text-xs text-muted-foreground">
            Only switch this on if your own site already collects and stores consent, for example a checkbox at
            checkout. Your server then sends <code>consent.confirmed</code> and the subscriber skips the confirmation
            email. You must be able to show that consent if asked.
          </p>
        </div>

        <ul
          v-if="errors.length"
          class="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
          role="alert"
        >
          <li v-for="message in errors" :key="message">{{ message }}</li>
        </ul>

        <DialogFooter>
          <Button type="button" variant="outline" :disabled="isSaving" @click="close">Cancel</Button>
          <Button type="submit" data-testid="newsletter-list-save" :disabled="isSaving">
            <Icon v-if="isSaving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            {{ list ? 'Save list' : 'Create list' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogScrollContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorDetails, apiErrorMessage } from '~/lib/api-error'
import { DEFAULT_NEWSLETTER_CONSENT_TEXT, slugifyListName } from '~/lib/newsletter'

function emptyDraft() {
  return {
    name: '',
    slug: '',
    description: '',
    consentText: DEFAULT_NEWSLETTER_CONSENT_TEXT,
    productIds: [],
    originsText: '',
    browserSignupsEnabled: false,
    showOnPublicSite: false,
    apiConsentAllowed: false,
  }
}

export default {
  name: 'NewsletterListDialog',
  props: {
    open: { type: Boolean, default: false },
    projectSlug: { type: String, required: true },
    projectIsPublic: { type: Boolean, default: false },
    products: { type: Array, default: () => [] },
    /** The list to edit; null creates one. */
    list: { type: Object, default: null },
  },
  emits: ['update:open', 'saved'],
  data() {
    return { draft: emptyDraft(), slugTouched: false, isSaving: false, errors: [] }
  },
  watch: {
    open(value) {
      if (!value) return
      this.errors = []
      this.slugTouched = Boolean(this.list)
      this.draft = this.list
        ? {
            name: this.list.name,
            slug: this.list.slug,
            description: this.list.description || '',
            consentText: this.list.consentText,
            productIds: [...(this.list.productIds || [])],
            originsText: (this.list.allowedOrigins || []).join('\n'),
            browserSignupsEnabled: this.list.browserSignupsEnabled,
            showOnPublicSite: this.list.showOnPublicSite,
            apiConsentAllowed: this.list.apiConsentAllowed,
          }
        : emptyDraft()
    },
  },
  methods: {
    close() {
      this.$emit('update:open', false)
    },
    onNameInput() {
      if (!this.slugTouched) this.draft.slug = slugifyListName(this.draft.name)
    },
    async save() {
      this.isSaving = true
      this.errors = []
      const body = {
        name: this.draft.name.trim(),
        slug: this.draft.slug.trim() || undefined,
        description: this.draft.description.trim() || null,
        consentText: this.draft.consentText.trim(),
        productIds: this.draft.productIds,
        allowedOrigins: this.draft.originsText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        browserSignupsEnabled: this.draft.browserSignupsEnabled,
        showOnPublicSite: this.draft.showOnPublicSite,
        apiConsentAllowed: this.draft.apiConsentAllowed,
      }
      try {
        const base = `/api/projects/${this.projectSlug}/newsletter/lists`
        const response = this.list
          ? await $fetch(`${base}/${this.list.id}`, { method: 'PUT', body })
          : await $fetch(base, { method: 'POST', body })
        toast.success(this.list ? 'List saved' : 'List created')
        this.$emit('saved', response?.data?.list)
        this.close()
      } catch (err) {
        const details = apiErrorDetails(err)
        const messages = Array.isArray(details) ? details.map((issue) => issue?.message).filter(Boolean) : []
        this.errors = messages.length ? messages : [apiErrorMessage(err, 'Could not save the list. Try again.')]
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
