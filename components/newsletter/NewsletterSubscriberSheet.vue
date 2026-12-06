<template>
  <Sheet :open="Boolean(subscriberId)" @update:open="(value) => !value && $emit('close')">
    <SheetContent class="w-full overflow-y-auto sm:max-w-lg" data-testid="newsletter-subscriber-sheet">
      <SheetHeader>
        <SheetTitle>{{ detail?.subscriber?.name || detail?.subscriber?.email || 'Subscriber' }}</SheetTitle>
        <SheetDescription v-if="detail?.subscriber?.name">{{ detail.subscriber.email }}</SheetDescription>
        <SheetDescription v-else>Lists and consent history</SheetDescription>
      </SheetHeader>

      <div v-if="isLoading" class="space-y-3 px-4">
        <Skeleton class="h-20 w-full" />
        <Skeleton class="h-40 w-full" />
      </div>

      <div v-else-if="error" class="space-y-3 px-4 text-center">
        <p class="text-sm text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" @click="load">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Try again
        </Button>
      </div>

      <div v-else-if="detail" class="space-y-6 px-4 pb-6">
        <section class="space-y-2">
          <h3 class="text-sm font-medium">Lists</h3>
          <ul class="space-y-2">
            <li
              v-for="sub in detail.subscriptions"
              :key="sub.listId"
              class="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm"
            >
              <div class="min-w-0">
                <p class="truncate font-medium">{{ sub.listName }}</p>
                <p class="text-xs text-muted-foreground">
                  {{ sourceLabel(sub.source) }} · {{ formatDate(sub.createdAt) }}
                </p>
              </div>
              <NewsletterStatusBadge :status="sub.status" short />
            </li>
          </ul>
        </section>

        <section class="space-y-2">
          <h3 class="text-sm font-medium">Details</h3>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt class="text-muted-foreground">Timezone</dt>
            <dd>{{ detail.subscriber.timezone || 'Not known' }}</dd>
            <dt class="text-muted-foreground">Language</dt>
            <dd>{{ detail.subscriber.locale || 'Not known' }}</dd>
            <dt class="text-muted-foreground">Inbox contact</dt>
            <dd>
              <NuxtLink
                v-if="detail.subscriber.contactId"
                :to="`/inbox/contacts/${detail.subscriber.contactId}`"
                class="underline hover:no-underline"
                >Open contact</NuxtLink
              >
              <span v-else>None</span>
            </dd>
            <template v-for="(value, key) in detail.subscriber.fields" :key="key">
              <dt class="text-muted-foreground">{{ key }}</dt>
              <dd class="break-words">{{ value }}</dd>
            </template>
          </dl>
        </section>

        <section class="space-y-2">
          <h3 class="text-sm font-medium">Consent history</h3>
          <p class="text-xs text-muted-foreground">
            What this person agreed to, when and where. Kept as proof of consent.
          </p>
          <ol class="space-y-3 border-l pl-4" data-testid="newsletter-consent-history">
            <li v-for="event in detail.consentHistory" :key="event.id" class="space-y-1 text-sm">
              <p class="font-medium">{{ actionLabel(event.action) }} · {{ event.listName }}</p>
              <p class="text-xs text-muted-foreground">
                {{ formatDateTime(event.occurredAt) }} · {{ sourceLabel(event.source) }}
                <template v-if="event.lawfulBasis === 'existing_customer_soft_opt_in'"> · Existing customer</template>
              </p>
              <p v-if="event.sourceDetail" class="break-all text-xs text-muted-foreground">{{ event.sourceDetail }}</p>
              <blockquote v-if="event.consentText" class="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                {{ event.consentText }}
              </blockquote>
            </li>
          </ol>
        </section>

        <div class="flex flex-wrap gap-2 border-t pt-4">
          <Button variant="outline" size="sm" @click="downloadJson">
            <Icon name="lucide:download" class="mr-2 h-4 w-4" />
            Download data (JSON)
          </Button>
          <Button
            v-if="canDelete"
            variant="outline"
            size="sm"
            class="text-destructive hover:text-destructive"
            data-testid="newsletter-subscriber-delete"
            @click="confirmingDelete = true"
          >
            <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
            Delete
          </Button>
        </div>
      </div>
    </SheetContent>
  </Sheet>

  <Dialog :open="confirmingDelete" @update:open="(value) => !value && (confirmingDelete = false)">
    <DialogContent class="sm:max-w-[450px]">
      <DialogHeader>
        <DialogTitle>Delete subscriber</DialogTitle>
        <DialogDescription>
          Delete {{ detail?.subscriber?.email }} and their consent history from this project? To erase someone from the
          whole workspace and keep them from being added again, use Workspace settings, Data and privacy.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" @click="confirmingDelete = false">Cancel</Button>
        <Button variant="destructive" :disabled="isDeleting" @click="remove">
          <Icon v-if="isDeleting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          Delete
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { NEWSLETTER_CONSENT_ACTION_LABELS, NEWSLETTER_SOURCE_LABELS } from '~/lib/newsletter'

export default {
  name: 'NewsletterSubscriberSheet',
  props: {
    projectSlug: { type: String, required: true },
    subscriberId: { type: String, default: null },
    canDelete: { type: Boolean, default: false },
  },
  emits: ['close', 'deleted'],
  data() {
    return { detail: null, isLoading: false, error: '', confirmingDelete: false, isDeleting: false }
  },
  watch: {
    subscriberId: {
      immediate: true,
      handler(value) {
        this.detail = null
        if (value) this.load()
      },
    },
  },
  methods: {
    async load() {
      const id = this.subscriberId
      this.isLoading = true
      this.error = ''
      try {
        const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/subscribers/${id}`)
        if (id === this.subscriberId) this.detail = response?.data || null
      } catch (err) {
        if (id === this.subscriberId) this.error = apiErrorMessage(err, 'Could not load the subscriber.')
      } finally {
        if (id === this.subscriberId) this.isLoading = false
      }
    },
    async remove() {
      this.isDeleting = true
      try {
        await $fetch(`/api/projects/${this.projectSlug}/newsletter/subscribers/${this.subscriberId}`, {
          method: 'DELETE',
        })
        toast.success('Subscriber deleted')
        this.confirmingDelete = false
        this.$emit('deleted', this.subscriberId)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the subscriber.'))
      } finally {
        this.isDeleting = false
      }
    },
    downloadJson() {
      if (!this.detail) return
      const blob = new Blob([JSON.stringify(this.detail, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `subscriber-${this.detail.subscriber.id}.json`
      link.click()
      URL.revokeObjectURL(url)
    },
    sourceLabel(source) {
      return NEWSLETTER_SOURCE_LABELS[source] || source
    },
    actionLabel(action) {
      return NEWSLETTER_CONSENT_ACTION_LABELS[action] || action
    },
    formatDate(value) {
      return value ? new Date(value).toLocaleDateString() : ''
    },
    formatDateTime(value) {
      return value ? new Date(value).toLocaleString() : ''
    },
  },
}
</script>
