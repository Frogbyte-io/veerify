<template>
  <div class="space-y-6" data-testid="project-settings-email">
    <!-- Domains -->
    <SupportSendingDomains :project-id="project.id" :addresses="addresses" @loaded="onDomainsLoaded" />

    <!-- Addresses -->
    <SettingsSection data-testid="mail-addresses" title="Addresses" bare>
      <template #description>
        Email addresses on your domains. Mail sent to an address is delivered to an inbox.
        <span v-if="usageLine" class="whitespace-nowrap" data-testid="mail-addresses-usage">
          {{ usageLine }}
        </span>
        <span v-if="forwardsLine" class="whitespace-nowrap" data-testid="mail-forwards-usage">
          {{ forwardsLine }}
        </span>
      </template>
      <template v-if="canAdmin && inboxEnabled" #actions>
        <Button
          size="sm"
          :disabled="isLoading || Boolean(error) || inboxes.length === 0 || addressLimitReached"
          :aria-describedby="addressLimitReached ? 'mail-address-add-reason' : undefined"
          data-testid="mail-address-add"
          @click="openCreate"
        >
          <Icon name="lucide:plus" class="h-4 w-4" aria-hidden="true" />
          New address
        </Button>
      </template>
      <div class="space-y-3">
        <p
          v-if="canAdmin && inboxEnabled && addressLimitReached"
          id="mail-address-add-reason"
          class="text-xs text-muted-foreground sm:text-right"
          data-testid="mail-address-add-reason"
        >
          Your workspace uses all {{ usage.limits.addresses }} addresses of its plan. Delete an address to add another.
        </p>
        <!-- Inbox tool is off -->
        <div
          v-if="!inboxEnabled"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted px-4 py-3 text-sm"
          data-testid="mail-addresses-inbox-off"
        >
          <p class="min-w-0 flex-1 text-muted-foreground">
            Addresses deliver to the Inbox, which is switched off for this project. Switch it on to create addresses and
            read their mail.
          </p>
          <Button
            v-if="canAdmin"
            size="sm"
            :disabled="isEnablingInbox"
            data-testid="mail-addresses-enable-inbox"
            @click="enableInbox"
          >
            <Icon v-if="isEnablingInbox" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Turn on Inbox
          </Button>
          <p v-else class="text-xs text-muted-foreground">Project admins can switch it on.</p>
        </div>

        <div v-if="isLoading" class="divide-y rounded-lg border" data-testid="mail-addresses-loading">
          <div v-for="i in 3" :key="i" class="flex items-center gap-4 px-3 py-2.5">
            <Skeleton class="h-4 w-48" />
            <Skeleton class="h-4 w-32" />
            <Skeleton class="ml-auto h-5 w-16" />
          </div>
        </div>

        <div v-else-if="error" class="text-sm" data-testid="mail-addresses-error">
          <p class="mb-2 text-destructive">{{ error }}</p>
          <Button variant="outline" size="sm" @click="load()">
            <Icon name="lucide:refresh-cw" class="h-4 w-4" />
            Retry
          </Button>
        </div>

        <template v-else>
          <div
            v-if="forwardingPausedDomains.length > 0"
            class="flex items-start gap-2 rounded-lg bg-warning/10 px-4 py-3 text-sm text-warning"
            role="status"
            data-testid="mail-forwarding-paused"
          >
            <Icon name="lucide:pause-circle" class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              Forwarding is paused until next month: the workspace reached its monthly forward limit. Mail still reaches
              the inbox.
            </p>
          </div>

          <div
            v-else-if="forwardsLevel === 'warning' || forwardsLevel === 'limit'"
            class="flex items-start gap-2 rounded-lg bg-warning/10 px-4 py-3 text-sm text-warning"
            role="status"
            data-testid="mail-forwards-warning"
          >
            <Icon name="lucide:alert-triangle" class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              The workspace has used {{ usage.used.forwardsThisMonth }} of {{ usage.limits.forwardsPerMonth }} forwards
              this month. At the limit, forwarding pauses until next month; mail still reaches the inbox.
            </p>
          </div>

          <p
            v-if="inboxEnabled && !inboxesLoadFailed && inboxes.length === 0 && canAdmin"
            class="rounded-lg bg-warning/10 px-4 py-3 text-sm text-warning"
            data-testid="mail-addresses-no-inbox"
          >
            This project has no inbox yet. Create one in
            <NuxtLink to="/inbox/settings" class="underline">Inbox settings</NuxtLink>
            before adding addresses.
          </p>
          <p v-if="inboxesLoadFailed" class="text-sm text-destructive" data-testid="mail-addresses-inboxes-error">
            Could not load the project's inboxes.
            <Button variant="link" size="sm" class="h-auto p-0" @click="loadInboxes">Retry</Button>
          </p>

          <p v-if="addresses.length === 0" class="text-sm text-muted-foreground" data-testid="mail-addresses-empty">
            No addresses yet.
          </p>

          <div v-else class="overflow-x-auto rounded-lg border">
            <table class="w-full text-sm" data-testid="mail-addresses-table">
              <thead class="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th class="px-3 py-2 font-medium">Address</th>
                  <th class="px-3 py-2 font-medium">Delivers to</th>
                  <th v-if="showProducts" class="px-3 py-2 font-medium">Product</th>
                  <th class="px-3 py-2 font-medium">Status</th>
                  <th v-if="canAdmin" class="px-3 py-2"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody class="divide-y">
                <tr v-for="row in addresses" :key="row.id" data-testid="mail-address-row" :data-address="row.address">
                  <td class="px-3 py-2.5">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="break-all font-mono text-[13px]">{{ row.address }}</span>
                      <Badge v-if="row.isCatchAll" variant="muted">Catch-all</Badge>
                    </div>
                  </td>
                  <td class="px-3 py-2.5">
                    <template v-if="row.deliverToInbox !== false || row.inboxFallback">
                      {{ row.inboxName }}
                      <span class="text-muted-foreground">· {{ BEHAVIOUR_LABELS[row.behaviour] }}</span>
                    </template>
                    <p
                      v-if="row.inboxFallback"
                      class="text-xs text-muted-foreground"
                      data-testid="mail-address-inbox-fallback"
                    >
                      {{ INBOX_FALLBACK_NOTE }}
                    </p>
                    <div
                      v-if="row.forwards && row.forwards.length > 0"
                      class="space-y-1"
                      data-testid="mail-address-forwards"
                    >
                      <div
                        v-for="forward in row.forwards"
                        :key="forward.id"
                        class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
                        data-testid="mail-address-forward"
                        :data-status="forward.status"
                      >
                        <span class="text-muted-foreground" aria-hidden="true">→</span>
                        <span class="break-all font-mono text-xs">{{ forward.email }}</span>
                        <Badge
                          :variant="forwardMeta(forward).variant"
                          class="px-1.5 py-px text-[11px]"
                          data-testid="mail-address-forward-status"
                        >
                          {{ forwardMeta(forward).label }}
                        </Badge>
                        <button
                          v-if="canAdmin && canResend(forward)"
                          type="button"
                          class="whitespace-nowrap text-xs text-primary underline-offset-2 hover:underline disabled:opacity-50"
                          :disabled="resendingForwards[forward.id] === true"
                          :aria-label="`Resend confirmation to ${forward.email}`"
                          data-testid="mail-address-forward-resend-inline"
                          @click="resendForward(forward)"
                        >
                          {{ resendingForwards[forward.id] ? 'Sending…' : 'Resend confirmation' }}
                        </button>
                      </div>
                    </div>
                  </td>
                  <td v-if="showProducts" class="px-3 py-2.5">
                    <span v-if="row.productName">{{ row.productName }}</span>
                    <span v-else class="text-muted-foreground">—</span>
                  </td>
                  <td class="px-3 py-2.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <Badge
                        :variant="statusMeta(row).variant"
                        :title="statusMeta(row).description"
                        data-testid="mail-address-status"
                      >
                        <Icon :name="statusMeta(row).icon" class="h-3 w-3" aria-hidden="true" />
                        {{ statusMeta(row).label }}
                      </Badge>
                      <span class="sr-only">{{ statusMeta(row).description }}</span>
                      <Badge v-if="row.isPrimary" variant="outline">Primary</Badge>
                    </div>
                  </td>
                  <td v-if="canAdmin" class="px-3 py-2.5">
                    <div v-if="row.kind !== 'platform'" class="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        :disabled="!inboxEnabled"
                        :aria-label="`Edit ${row.address}`"
                        data-testid="mail-address-edit"
                        @click="openEdit(row)"
                      >
                        <Icon name="lucide:pencil" class="h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="text-destructive hover:text-destructive"
                        :aria-label="`Delete ${row.address}`"
                        title="Delete"
                        data-testid="mail-address-delete"
                        @click="openDelete(row)"
                      >
                        <Icon name="lucide:trash-2" class="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </SettingsSection>

    <MailAddressDialog
      v-model:open="isEditorOpen"
      :address="editing"
      :domains="domains"
      :inboxes="inboxes"
      :products="products"
      :forwarding="forwarding"
      :project-slug="project.slug"
      @saved="load({ silent: true })"
      @saved-forwards="load({ silent: true })"
    />

    <!-- Delete confirmation -->
    <Dialog :open="isDeleteOpen" @update:open="onDeleteToggle">
      <DialogContent class="sm:max-w-[440px]" data-testid="mail-address-delete-dialog">
        <DialogHeader>
          <DialogTitle>Delete {{ deleteTarget?.address }}</DialogTitle>
          <DialogDescription>
            Mail sent to this address will no longer reach
            {{ deleteTarget?.inboxName ? `the "${deleteTarget.inboxName}" inbox` : 'the inbox' }}. Existing
            conversations are kept.
          </DialogDescription>
        </DialogHeader>
        <p v-if="deleteError" class="text-sm text-destructive" role="alert">{{ deleteError }}</p>
        <DialogFooter>
          <Button variant="outline" :disabled="isDeleting" @click="onDeleteToggle(false)">Cancel</Button>
          <Button
            variant="destructive"
            :disabled="isDeleting"
            data-testid="mail-address-delete-confirm"
            @click="confirmDelete"
          >
            <Icon v-if="isDeleting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Delete address
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { resolveProjectModules } from '~/lib/modules'
import {
  INBOX_FALLBACK_NOTE,
  canResendForwardConfirmation,
  forwardStatusLabel,
  MAIL_ADDRESS_BEHAVIOUR_LABELS,
} from '~/lib/mail-address'
import { isAtLimit, usageLevel } from '~/lib/mail-setup'

const FORWARD_META = {
  pending: { variant: 'warning' },
  verified: { variant: 'success' },
  suspended: { variant: 'danger' },
  revoked: { variant: 'muted' },
}

const STATUS_META = {
  active: {
    label: 'Receiving',
    description: 'Mail sent to this address arrives.',
    icon: 'lucide:check-circle-2',
    variant: 'success',
  },
  failed: {
    label: 'Not receiving yet',
    description: "Veerify couldn't set this address up with the mail provider yet. It retries automatically.",
    icon: 'lucide:alert-circle',
    variant: 'danger',
  },
  platform: {
    label: 'Veerify address',
    description: 'Forward mail from your own mailbox to this address to bring it into the inbox.',
    icon: 'lucide:corner-down-right',
    variant: 'muted',
  },
  waiting: {
    label: 'Waiting for domain',
    description: 'Mail arrives once the domain is verified and its MX record is published.',
    icon: 'lucide:clock',
    variant: 'muted',
  },
}

export default {
  name: 'ProjectSettingsEmail',

  props: {
    project: { type: Object, required: true },
    products: { type: Array, default: () => [] },
  },

  emits: ['updated'],

  data() {
    return {
      addresses: [],
      usage: null,
      mailDomains: [],
      forwarding: false,
      isLoading: true,
      error: null,
      inboxes: [],
      inboxesLoadFailed: false,
      /** Domains from the SupportSendingDomains list (already filtered to the project). */
      domainsInfo: null,
      requestToken: 0,
      isUnmounted: false,

      isEditorOpen: false,
      editing: null,

      isDeleteOpen: false,
      deleteTarget: null,
      deleteError: '',
      isDeleting: false,

      isEnablingInbox: false,
      INBOX_FALLBACK_NOTE,
      BEHAVIOUR_LABELS: MAIL_ADDRESS_BEHAVIOUR_LABELS,
      /** Destination id -> a resend is in flight. */
      resendingForwards: {},
    }
  },

  computed: {
    canAdmin() {
      return this.project?.role === 'admin'
    },
    inboxEnabled() {
      return resolveProjectModules(this.project?.settings).supportEnabled === true
    },
    showProducts() {
      return this.products.length > 1
    },
    domains() {
      return this.domainsInfo?.domains || []
    },
    usageLine() {
      const used = this.usage?.used?.addresses
      const limit = this.usage?.limits?.addresses
      if (typeof used !== 'number' || typeof limit !== 'number') return ''
      return `${used} of ${limit} addresses in this workspace.`
    },
    forwardsLine() {
      if (!this.forwarding) return ''
      const used = this.usage?.used?.forwardsThisMonth
      const limit = this.usage?.limits?.forwardsPerMonth
      if (typeof used !== 'number' || typeof limit !== 'number') return ''
      return `${used} of ${limit} forwards this month.`
    },
    /** ok | warning (≥ 80 %) | limit | unknown, for the monthly forwards. */
    forwardsLevel() {
      if (!this.forwarding) return 'unknown'
      return usageLevel(this.usage?.used?.forwardsThisMonth, this.usage?.limits?.forwardsPerMonth)
    },
    addressLimitReached() {
      return isAtLimit(this.usage?.used?.addresses, this.usage?.limits?.addresses)
    },
    forwardingPausedDomains() {
      return this.forwarding ? this.mailDomains.filter((domain) => domain.forwardingPaused) : []
    },
  },

  watch: {
    'project.id'() {
      this.addresses = []
      this.usage = null
      this.mailDomains = []
      this.forwarding = false
      this.inboxes = []
      this.domainsInfo = null
      this.load()
      this.loadInboxes()
    },
    inboxEnabled() {
      this.loadInboxes()
    },
  },

  mounted() {
    this.load()
    this.loadInboxes()
  },

  beforeUnmount() {
    this.isUnmounted = true
    this.requestToken += 1
  },

  methods: {
    errorMessage(err, fallback) {
      return err?.data?.data?.error?.message || err?.data?.error?.message || err?.statusMessage || fallback
    },

    statusMeta(row) {
      if (row.kind === 'platform') return STATUS_META.platform
      if (row.routeStatus === 'active') return STATUS_META.active
      if (row.routeStatus === 'failed') return STATUS_META.failed
      return STATUS_META.waiting
    },

    forwardMeta(forward) {
      return { ...(FORWARD_META[forward.status] || FORWARD_META.pending), label: forwardStatusLabel(forward) }
    },

    canResend(forward) {
      return canResendForwardConfirmation(forward)
    },

    /** Same endpoint as the editor's Resend (and MCP `mail_resend_forward_confirmation`). */
    async resendForward(forward) {
      if (this.resendingForwards[forward.id]) return
      this.resendingForwards = { ...this.resendingForwards, [forward.id]: true }
      try {
        await $fetch(
          `/api/projects/${encodeURIComponent(this.project.slug)}/mail/destinations/${encodeURIComponent(forward.id)}/resend`,
          { method: 'POST' }
        )
        toast.success(`Confirmation email sent to ${forward.email}`)
        await this.load({ silent: true })
      } catch (err) {
        const status = err?.statusCode || err?.status
        const seconds = Number.parseInt(err?.response?.headers?.get?.('retry-after') ?? '', 10)
        if (status === 429) {
          toast.error(
            Number.isFinite(seconds) && seconds > 0
              ? `Too many requests. Try again in ${Math.ceil(seconds / 60)} min.`
              : 'Too many requests. Try again in a little while.'
          )
        } else if (status === 409) {
          toast.error('This address has already confirmed.')
          await this.load({ silent: true })
        } else {
          toast.error(this.errorMessage(err, 'Could not resend the confirmation email'))
        }
      } finally {
        this.resendingForwards = { ...this.resendingForwards, [forward.id]: false }
      }
    },

    onDomainsLoaded(info, projectId, meta) {
      if (projectId && projectId !== this.project.id) return
      this.domainsInfo = info
      // The domains card refreshes while a domain is being set up: refresh addresses and
      // receiving with it, quietly (a failed background refresh keeps what is shown).
      if (meta?.poll && !this.isLoading) this.load({ silent: true, quiet: true })
    },

    async load({ silent = false, quiet = false } = {}) {
      const token = ++this.requestToken
      const slug = this.project.slug
      if (!silent) {
        this.isLoading = true
        this.error = null
      }
      try {
        const response = await $fetch(`/api/projects/${encodeURIComponent(slug)}/mail/addresses`)
        if (this.isUnmounted || token !== this.requestToken) return
        const data = response?.data || response
        this.addresses = data?.addresses || []
        this.usage = data?.usage || null
        this.mailDomains = data?.domains || []
        this.forwarding = data?.forwarding === true
        this.error = null
      } catch (err) {
        if (this.isUnmounted || token !== this.requestToken) return
        if (!silent) this.error = this.errorMessage(err, 'Failed to load addresses')
        else if (!quiet) toast.error(this.errorMessage(err, 'Failed to refresh addresses'))
      } finally {
        if (!this.isUnmounted && token === this.requestToken) this.isLoading = false
      }
    },

    async loadInboxes() {
      this.inboxesLoadFailed = false
      if (!this.inboxEnabled) {
        this.inboxes = []
        return
      }
      const projectId = this.project.id
      try {
        const response = await $fetch('/api/support/inboxes', { params: { projectId } })
        if (this.isUnmounted || projectId !== this.project.id) return
        this.inboxes = response?.data?.inboxes || []
      } catch {
        if (this.isUnmounted || projectId !== this.project.id) return
        this.inboxes = []
        this.inboxesLoadFailed = true
      }
    },

    openCreate() {
      this.editing = null
      this.isEditorOpen = true
    },

    openEdit(row) {
      this.editing = row
      this.isEditorOpen = true
    },

    openDelete(row) {
      this.deleteTarget = row
      this.deleteError = ''
      this.isDeleteOpen = true
    },

    onDeleteToggle(open) {
      if (!open && this.isDeleting) return
      this.isDeleteOpen = open
    },

    async confirmDelete() {
      const row = this.deleteTarget
      if (!row || this.isDeleting) return
      this.isDeleting = true
      this.deleteError = ''
      try {
        await $fetch(
          `/api/support/inboxes/${encodeURIComponent(row.inboxId)}/addresses/${encodeURIComponent(row.id)}`,
          {
            method: 'DELETE',
          }
        )
        toast.success(`Deleted ${row.address}`)
        this.isDeleteOpen = false
        await this.load({ silent: true })
      } catch (err) {
        this.deleteError = this.errorMessage(err, 'Could not delete this address')
      } finally {
        this.isDeleting = false
      }
    },

    /** Same call as the Tools tab: PUT the merged project settings. */
    async enableInbox() {
      if (this.isEnablingInbox) return
      this.isEnablingInbox = true
      try {
        const response = await $fetch(`/api/projects/${encodeURIComponent(this.project.slug)}`, {
          method: 'PUT',
          body: { settings: { ...this.project.settings, supportEnabled: true } },
        })
        this.$emit('updated', response?.data || response)
        if (import.meta.client) window.dispatchEvent(new CustomEvent('veerify:project-modules-changed'))
        toast.success('Inbox is on')
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to switch on the Inbox'))
      } finally {
        this.isEnablingInbox = false
      }
    },
  },
}
</script>
