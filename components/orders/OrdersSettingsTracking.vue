<template>
  <!-- Orders settings → Tracking: live tracking and the address shipping emails are forwarded to. -->
  <div class="grid gap-6">
    <SettingsSection title="Live tracking" data-testid="orders-settings-live">
      <SettingsRow
        label="Parcel status"
        :description="
          live
            ? 'Parcels are followed through 17TRACK. Items become received when every parcel is delivered.'
            : 'Not set up on this server. Parcels link to the carrier, and you mark them received yourself.'
        "
      >
        <Badge :variant="live ? 'success' : 'muted'">{{ live ? 'On' : 'Off' }}</Badge>
      </SettingsRow>
    </SettingsSection>

    <SettingsSection
      title="Orders email"
      description="Use this address at the stores, or forward shipping emails to it. The tracking numbers in them are added to the right order of any project in the workspace. Emails that can't be matched stay in the Inbox."
      data-testid="orders-settings-email"
    >
      <div v-if="isLoading" class="space-y-2 p-4"><Skeleton class="h-8 w-full" /></div>
      <div v-else-if="error" class="px-4 py-3 text-sm">
        <p class="text-destructive">{{ error }}</p>
        <Button variant="outline" size="sm" class="mt-2" @click="load">Try again</Button>
      </div>
      <template v-else>
        <SettingsRow
          v-for="address in orderAddresses"
          :key="address.id"
          :label="address.address"
          :description="`Unmatched emails go to ${address.inboxName}`"
          data-testid="orders-email-address"
        >
          <Badge v-if="address.routeStatus === 'failed'" variant="danger">Not receiving yet</Badge>
          <Button variant="ghost" size="sm" @click="copy(address.address)">Copy</Button>
        </SettingsRow>
        <div v-if="!inboxes.length" class="px-4 py-3 text-sm text-muted-foreground" data-testid="orders-email-no-inbox">
          The address lives in this project's Inbox.
          <NuxtLink to="/project/settings?tab=tools" class="underline underline-offset-2">Switch the Inbox on</NuxtLink>
          and give it an address on your domain first.
        </div>
        <div v-else-if="canManage" class="flex flex-wrap items-center gap-3 px-4 py-3">
          <Button size="sm" data-testid="orders-email-new" @click="dialogOpen = true">New address</Button>
          <NuxtLink to="/project/settings?tab=email" class="text-xs text-muted-foreground underline underline-offset-2"
            >Manage email addresses</NuxtLink
          >
        </div>
        <p v-else-if="!orderAddresses.length" class="px-4 py-3 text-xs text-muted-foreground">
          No address yet. Project admins can add one.
        </p>
      </template>
    </SettingsSection>

    <MailAddressDialog
      v-model:open="dialogOpen"
      :domains="domains"
      :inboxes="inboxes"
      :project-slug="project.slug"
      initial-behaviour="orders"
      @saved="load"
    />
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

export default {
  name: 'OrdersSettingsTracking',
  props: {
    project: { type: Object, required: true },
    live: { type: Boolean, default: false },
    canManage: { type: Boolean, default: false },
  },
  data() {
    return { isLoading: true, error: null, addresses: [], inboxes: [], domains: [], dialogOpen: false }
  },
  computed: {
    orderAddresses() {
      return this.addresses.filter((address) => address.behaviour === 'orders')
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      this.error = null
      const projectId = this.project.id
      try {
        const [addresses, inboxes, domains] = await Promise.all([
          $fetch(`/api/projects/${encodeURIComponent(this.project.slug)}/mail/addresses`),
          // Refused while the Inbox is off
          $fetch('/api/support/inboxes', { params: { projectId } }).catch(() => null),
          this.canManage
            ? $fetch(`/api/support/projects/${encodeURIComponent(projectId)}/sending-domains`).catch(() => null)
            : null,
        ])
        this.addresses = addresses.data.addresses
        this.inboxes = inboxes?.data?.inboxes || []
        this.domains = domains?.data?.domains || []
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load the email addresses')
      } finally {
        this.isLoading = false
      }
    },
    async copy(address) {
      try {
        await navigator.clipboard.writeText(address)
        toast.success('Address copied')
      } catch {
        toast.error('Could not copy')
      }
    },
  },
}
</script>
