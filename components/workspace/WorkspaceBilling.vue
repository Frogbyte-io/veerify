<template>
  <div data-testid="settings-billing-panel" class="space-y-6">
    <SettingsSection title="Billing" description="Manage your subscription and billing information.">
      <SettingsRow icon="lucide:credit-card" label="Professional Plan" description="$29/month - Billed monthly">
        <Button type="button" size="sm">Manage Subscription</Button>
      </SettingsRow>

      <SettingsRow icon="lucide:wallet" label="Payment Method">
        <template #description>
          <span class="flex items-center gap-2">
            <span class="rounded bg-muted px-1 text-[10px] font-bold text-foreground">VISA</span>
            <span class="font-mono">•••• •••• •••• 4242</span>
          </span>
        </template>
        <Button type="button" variant="ghost" size="sm">Change</Button>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection
      title="Billing Contacts"
      description="Add additional emails that should receive billing receipts and invoices in copy."
      padded
    >
      <div v-if="isLoading" class="space-y-3">
        <Skeleton class="h-5 w-48" />
        <Skeleton class="h-8 w-full" />
      </div>

      <div v-else class="space-y-3">
        <div v-if="billingCcEmails.length" class="flex flex-wrap gap-2" data-testid="billing-contacts-list">
          <Badge
            v-for="email in billingCcEmails"
            :key="email"
            variant="muted"
            class="flex items-center gap-1 pr-1 text-foreground"
            data-testid="billing-contact-item"
          >
            <span>{{ email }}</span>
            <button
              type="button"
              class="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
              @click="removeContactEmail(email)"
            >
              <Icon name="lucide:x" class="h-3 w-3" />
            </button>
          </Badge>
        </div>
        <p v-else class="text-sm text-muted-foreground" data-testid="billing-contacts-empty">
          No additional billing contacts configured.
        </p>

        <div class="flex flex-col gap-2 sm:flex-row">
          <Input
            id="billing-contacts-input"
            v-model="newContactEmail"
            data-testid="billing-contacts-input"
            type="email"
            placeholder="finance@example.com"
            @keydown.enter.prevent="addContactEmail"
          />
          <Button
            type="button"
            data-testid="billing-contacts-add"
            variant="outline"
            :disabled="!canAddContact"
            @click="addContactEmail"
          >
            Add Contact
          </Button>
        </div>

        <p v-if="newContactEmail && !isValidNewEmail" class="text-xs text-destructive">Enter a valid email address.</p>
        <p v-else-if="isDuplicateNewEmail" class="text-xs text-destructive">This contact email is already added.</p>
      </div>

      <template v-if="!isLoading" #footer>
        <Button
          type="button"
          data-testid="billing-contacts-save"
          :disabled="isSaving || !hasChanges || !organizationSlug"
          @click="saveBillingContacts"
        >
          <Icon v-if="isSaving" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          Save Contacts
        </Button>
      </template>
    </SettingsSection>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'

export default {
  name: 'WorkspaceBilling',
  data() {
    return {
      organizationSlug: '',
      billingCcEmails: [],
      originalBillingCcEmails: [],
      newContactEmail: '',
      isLoading: true,
      isSaving: false,
    }
  },
  computed: {
    normalizedNewEmail() {
      return this.newContactEmail.trim().toLowerCase()
    },
    isValidNewEmail() {
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.normalizedNewEmail)
    },
    isDuplicateNewEmail() {
      return this.billingCcEmails.includes(this.normalizedNewEmail)
    },
    canAddContact() {
      return this.isValidNewEmail && !this.isDuplicateNewEmail && this.billingCcEmails.length < 10
    },
    hasChanges() {
      return JSON.stringify(this.billingCcEmails) !== JSON.stringify(this.originalBillingCcEmails)
    },
  },
  async mounted() {
    await this.loadBillingContacts()
  },
  methods: {
    async loadBillingContacts() {
      this.isLoading = true
      try {
        const activeOrg = await $fetch('/api/auth/organization/get-full-organization').catch(() => null)
        let slug = activeOrg?.slug || ''

        if (!slug && activeOrg?.id) {
          const listedOrgs = await $fetch('/api/auth/organization/list').catch(() => null)
          const organizations = Array.isArray(listedOrgs) ? listedOrgs : listedOrgs?.data || []
          const matched = organizations.find((org) => org.id === activeOrg.id)
          slug = matched?.slug || ''
        }

        if (!slug) return

        this.organizationSlug = slug
        const response = await $fetch(`/api/orgs/${slug}`).catch(() => null)
        const savedEmails = response?.data?.settings?.billingCcEmails
        const normalized = Array.isArray(savedEmails)
          ? Array.from(
              new Set(
                savedEmails
                  .filter((email) => typeof email === 'string')
                  .map((email) => email.trim().toLowerCase())
                  .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
              )
            )
          : []

        this.billingCcEmails = normalized
        this.originalBillingCcEmails = [...normalized]
      } catch (error) {
        console.error('Failed to load billing contacts:', error)
        toast.error('Failed to load billing contacts')
      } finally {
        this.isLoading = false
      }
    },
    addContactEmail() {
      if (!this.canAddContact) return
      this.billingCcEmails = [...this.billingCcEmails, this.normalizedNewEmail]
      this.newContactEmail = ''
    },
    removeContactEmail(email) {
      this.billingCcEmails = this.billingCcEmails.filter((item) => item !== email)
    },
    async saveBillingContacts() {
      if (!this.organizationSlug || !this.hasChanges) return

      this.isSaving = true
      try {
        await $fetch(`/api/orgs/${this.organizationSlug}`, {
          method: 'PUT',
          body: {
            settings: {
              billingCcEmails: this.billingCcEmails,
            },
          },
        })

        this.originalBillingCcEmails = [...this.billingCcEmails]
        toast.success('Billing contacts updated')
      } catch (error) {
        console.error('Failed to save billing contacts:', error)
        toast.error('Failed to save billing contacts')
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
