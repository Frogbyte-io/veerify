<template>
  <PageContainer data-testid="orders-settings-page">
    <PageHeader
      title="Orders settings"
      description="Defaults, delivery addresses, who pays, and tracking"
      back-to="/orders"
      back-label="Orders"
    />

    <div v-if="!isLoading && disabled">
      <ToolSwitchedOff tool="Orders" icon="lucide:shopping-cart" :is-admin="isAdmin" />
    </div>
    <div v-else-if="!isLoading && error" class="rounded-lg border bg-card px-4 py-10 text-center text-sm">
      <p class="text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" class="mt-3" @click="load">Try again</Button>
    </div>

    <SettingsTabs
      v-else
      :tabs="tabs"
      default-tab="defaults"
      test-id-prefix="orders-settings"
      :loading="isLoading"
      :skeleton-count="3"
    >
      <template #default="{ active, warm }">
        <div v-if="warm.includes('defaults')" v-show="active === 'defaults'" class="grid gap-6">
          <SettingsSection
            :title="`Defaults for ${projectName}`"
            description="New items of this project get these. Each item can change them."
            data-testid="orders-settings-defaults"
          >
            <SettingsRow label="Deliver to" description="Where things are sent">
              <Select
                :model-value="defaults.addressId || NONE"
                :disabled="!isAdmin"
                @update:model-value="setDefault('addressId', $event)"
              >
                <SelectTrigger class="w-56" data-testid="orders-default-address"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NONE">No default</SelectItem>
                  <SelectItem v-for="address in addresses" :key="address.id" :value="address.id">{{
                    address.label
                  }}</SelectItem>
                </SelectContent>
              </Select>
            </SettingsRow>
            <SettingsRow label="Who pays" description="The company the order is for">
              <Select
                :model-value="defaults.payerId || NONE"
                :disabled="!isAdmin"
                @update:model-value="setDefault('payerId', $event)"
              >
                <SelectTrigger class="w-56" data-testid="orders-default-payer"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NONE">No default</SelectItem>
                  <SelectItem v-for="payer in payers" :key="payer.id" :value="payer.id">{{ payer.name }}</SelectItem>
                </SelectContent>
              </Select>
            </SettingsRow>
            <p v-if="!isAdmin" class="px-4 py-3 text-xs text-muted-foreground">Project admins can change this.</p>
          </SettingsSection>
        </div>

        <div v-if="warm.includes('addresses')" v-show="active === 'addresses'" class="grid gap-6">
          <SettingsSection
            title="Delivery addresses"
            description="Shared by every project in the workspace: the office, the workshop, someone's home, a fulfilment warehouse."
            data-testid="orders-settings-addresses"
          >
            <SettingsRow
              v-for="address in addresses"
              :key="address.id"
              :label="address.label"
              :description="address.details"
            >
              <Button
                variant="ghost"
                size="sm"
                class="text-muted-foreground hover:text-destructive"
                @click="remove('addresses', address.id)"
              >
                Delete
              </Button>
            </SettingsRow>
            <form class="flex flex-wrap items-end gap-2 px-4 py-3" @submit.prevent="addAddress">
              <Input
                v-model="newAddress.label"
                placeholder="Name, e.g. Office, Oslo"
                class="w-56"
                data-testid="orders-new-address-label"
              />
              <Input v-model="newAddress.details" placeholder="Street, postcode and city" class="min-w-0 flex-1" />
              <Button type="submit" size="sm" :disabled="!newAddress.label.trim()" data-testid="orders-new-address-add"
                >Add address</Button
              >
            </form>
          </SettingsSection>
        </div>

        <div v-if="warm.includes('payers')" v-show="active === 'payers'" class="grid gap-6">
          <SettingsSection
            title="Who pays"
            description="The companies orders are paid by, shared by every project in the workspace."
            data-testid="orders-settings-payers"
          >
            <SettingsRow v-for="payer in payers" :key="payer.id" :label="payer.name">
              <Button
                variant="ghost"
                size="sm"
                class="text-muted-foreground hover:text-destructive"
                @click="remove('payers', payer.id)"
              >
                Delete
              </Button>
            </SettingsRow>
            <form class="flex flex-wrap items-end gap-2 px-4 py-3" @submit.prevent="addPayer">
              <Input
                v-model="newPayer"
                placeholder="Company name, e.g. Frogbyte AS"
                class="w-72"
                data-testid="orders-new-payer"
              />
              <Button type="submit" size="sm" :disabled="!newPayer.trim()" data-testid="orders-new-payer-add"
                >Add</Button
              >
            </form>
          </SettingsSection>
        </div>

        <OrdersSettingsTracking
          v-if="warm.includes('tracking')"
          v-show="active === 'tracking'"
          :project="project"
          :live="liveTracking"
          :can-manage="isAdmin"
        />
      </template>
    </SettingsTabs>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'

const NONE = '__none__'

export default {
  name: 'OrdersSettingsPage',
  data() {
    return {
      NONE,
      isLoading: true,
      disabled: false,
      error: null,
      project: null,
      addresses: [],
      payers: [],
      defaults: { addressId: null, payerId: null },
      newAddress: { label: '', details: '' },
      newPayer: '',
      liveTracking: false,
      tabs: [
        { id: 'defaults', label: 'Defaults', icon: 'lucide:sliders-horizontal' },
        { id: 'addresses', label: 'Addresses', icon: 'lucide:map-pin' },
        { id: 'payers', label: 'Who pays', icon: 'lucide:building-2' },
        { id: 'tracking', label: 'Tracking', icon: 'lucide:truck' },
      ],
    }
  },
  computed: {
    isAdmin() {
      return this.project?.role === 'admin'
    },
    projectName() {
      return this.project?.name || 'this project'
    },
  },
  created() {
    useHead({ title: 'Orders settings' })
  },
  async mounted() {
    window.addEventListener('veerify:active-project-changed', this.load)
    await this.load()
  },
  beforeUnmount() {
    window.removeEventListener('veerify:active-project-changed', this.load)
  },
  methods: {
    async load() {
      this.isLoading = true
      this.error = null
      this.disabled = false
      try {
        const context = await loadActiveProject()
        this.project = context?.project || null
        if (!context?.modules?.ordersEnabled) {
          this.disabled = true
          return
        }
        const base = `/api/orders/projects/${encodeURIComponent(this.project.id)}`
        const [addresses, payers, defaults] = await Promise.all([
          $fetch('/api/orders/addresses'),
          $fetch('/api/orders/payers'),
          $fetch(`${base}/defaults`),
        ])
        this.addresses = addresses.data.addresses
        this.payers = payers.data.payers
        this.defaults = { addressId: defaults.data.addressId, payerId: defaults.data.payerId }
        this.liveTracking = defaults.data.liveTracking
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not load Orders settings')
      } finally {
        this.isLoading = false
      }
    },
    async setDefault(field, value) {
      const id = value === NONE ? null : value
      const before = { ...this.defaults }
      this.defaults = { ...this.defaults, [field]: id }
      try {
        await $fetch(`/api/orders/projects/${encodeURIComponent(this.project.id)}/defaults`, {
          method: 'PUT',
          body: { [field]: id },
        })
        toast.success('Saved')
      } catch (err) {
        this.defaults = before
        toast.error(apiErrorMessage(err, 'Could not save'))
      }
    },
    async addAddress() {
      try {
        const response = await $fetch('/api/orders/addresses', { method: 'POST', body: { ...this.newAddress } })
        this.addresses = [...this.addresses, response.data.address].sort((a, b) => a.label.localeCompare(b.label))
        this.newAddress = { label: '', details: '' }
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the address'))
      }
    },
    async addPayer() {
      try {
        const response = await $fetch('/api/orders/payers', { method: 'POST', body: { name: this.newPayer } })
        this.payers = [...this.payers, response.data.payer].sort((a, b) => a.name.localeCompare(b.name))
        this.newPayer = ''
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the payer'))
      }
    },
    async remove(kind, id) {
      try {
        await $fetch(`/api/orders/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' })
        this[kind] = this[kind].filter((row) => row.id !== id)
        if (kind === 'addresses' && this.defaults.addressId === id) this.defaults.addressId = null
        if (kind === 'payers' && this.defaults.payerId === id) this.defaults.payerId = null
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete'))
      }
    },
  },
}
</script>
