<template>
  <!-- One item: docked next to the list on wide screens, in a sheet on phones. Fields save on change. -->
  <div class="flex h-full min-h-0 flex-col bg-card" data-testid="order-item-pane">
    <div class="flex h-11 shrink-0 items-center gap-1 border-b pr-2 pl-4 text-[13px]">
      <span class="text-muted-foreground">{{ position }}</span>
      <div class="ml-auto flex items-center gap-0.5">
        <Button variant="ghost" size="icon" class="h-7 w-7" aria-label="Previous item" @click="$emit('step', -1)">
          <Icon name="lucide:chevron-up" class="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" class="h-7 w-7" aria-label="Next item" @click="$emit('step', 1)">
          <Icon name="lucide:chevron-down" class="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          aria-label="Close"
          data-testid="order-pane-close"
          @click="$emit('close')"
        >
          <Icon name="lucide:x" class="h-4 w-4" />
        </Button>
      </div>
    </div>

    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      <div class="flex gap-3">
        <div class="grid h-[72px] w-[72px] shrink-0 place-items-center overflow-hidden rounded-lg border bg-background">
          <img
            v-if="item.imageUrl && !imageFailed"
            :src="item.imageUrl"
            alt=""
            class="h-full w-full object-contain"
            referrerpolicy="no-referrer"
            @error="imageFailed = true"
          />
          <Icon v-else name="lucide:package" class="h-7 w-7 text-muted-foreground" />
        </div>
        <div class="min-w-0 flex-1">
          <textarea
            :value="item.name"
            rows="2"
            class="-mx-1 w-full resize-none rounded px-1 text-[15px] leading-snug font-semibold outline-none hover:bg-muted/60 focus:bg-muted/60"
            aria-label="Name"
            data-testid="order-pane-name"
            @change="save({ name: $event.target.value.trim() || item.name })"
          />
          <div class="mt-1 flex min-w-0 items-center gap-1.5 text-[13px]">
            <OrderStoreBadge :store-key="item.storeKey" />
            <span class="truncate">{{ storeName(item.storeKey) }}</span>
            <a
              v-if="item.url"
              :href="item.url"
              target="_blank"
              rel="noopener noreferrer"
              class="ml-1 inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
            >
              Open <Icon name="lucide:arrow-up-right" class="h-3 w-3" />
            </a>
          </div>
          <div class="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[13px]">
            <span class="font-mono font-medium tabular-nums">{{ formatMoney(total, item.currency) }}</span>
            <span class="text-xs text-muted-foreground">{{ priceNote }}</span>
            <button
              v-if="item.url"
              type="button"
              class="text-xs text-muted-foreground underline-offset-2 hover:underline"
              :disabled="refreshing"
              data-testid="order-pane-refresh"
              @click="refresh"
            >
              {{ refreshing ? 'Checking…' : 'Check again' }}
            </button>
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 text-xs" data-testid="order-pane-steps">
        <template v-for="(step, index) in steps" :key="step.key">
          <span class="inline-flex items-center gap-1.5">
            <span
              :class="[
                'h-2 w-2 rounded-full',
                step.state === 'done'
                  ? 'bg-success'
                  : step.state === 'now'
                    ? 'bg-primary ring-3 ring-primary/20'
                    : 'bg-border',
              ]"
            />
            <span :class="step.state === 'now' ? 'font-medium' : 'text-muted-foreground'">{{ step.label }}</span>
          </span>
          <span v-if="index < steps.length - 1" class="text-muted-foreground/60">—</span>
        </template>
      </div>
      <p
        v-if="displayStatus(item) === 'ordering'"
        class="flex items-center gap-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs text-primary dark:text-info"
        data-testid="order-pane-claim"
      >
        <span class="min-w-0 flex-1">
          {{
            claimedByOther
              ? `${claimerName} started ordering this ${claimAge}. Leave it to them, or ask first.`
              : `You started ordering this ${claimAge}.`
          }}
        </span>
        <button
          type="button"
          class="shrink-0 font-medium underline-offset-2 hover:underline"
          data-testid="order-pane-release"
          @click="$emit('action', 'unclaim')"
        >
          {{ claimedByOther ? 'Release' : 'Stop ordering' }}
        </button>
      </p>

      <div class="divide-y border-y text-[13px]">
        <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">Quantity</span>
          <Input
            type="number"
            min="1"
            :model-value="item.quantity"
            class="h-7 w-20 font-mono"
            aria-label="Quantity"
            data-testid="order-pane-quantity"
            @change="saveNumber('quantity', $event.target.value)"
          />
        </div>
        <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">Price of one</span>
          <div class="flex items-center gap-1.5">
            <Input
              :model-value="unitPriceText"
              inputmode="decimal"
              placeholder="—"
              class="h-7 w-24 font-mono"
              aria-label="Price of one"
              data-testid="order-pane-price"
              @change="savePrice($event.target.value)"
            />
            <span class="text-xs text-muted-foreground">{{ item.currency }}</span>
          </div>
        </div>
        <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">Flag</span>
          <div class="flex gap-1">
            <Button
              size="sm"
              :variant="item.needed ? 'secondary' : 'ghost'"
              :class="['h-7', item.needed ? 'text-warning' : '']"
              data-testid="order-pane-needed"
              @click="save({ needed: true })"
            >
              Needed
            </Button>
            <Button
              size="sm"
              :variant="item.needed ? 'ghost' : 'secondary'"
              class="h-7"
              data-testid="order-pane-nice"
              @click="save({ needed: false })"
            >
              Nice to have
            </Button>
          </div>
        </div>
        <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">Project</span>
          <span class="truncate">{{ projectName }}</span>
        </div>
        <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">For</span>
          <Input
            :model-value="item.forLabel || ''"
            placeholder="Task, epic or product"
            class="h-7"
            aria-label="For"
            @change="save({ forLabel: $event.target.value.trim() || null })"
          />
        </div>
        <OrderPaneSelect
          label="Deliver to"
          :value="item.addressId"
          :options="addressOptions"
          :default-id="projectDefaults.addressId"
          empty="No address"
          test-id="order-pane-address"
          @change="save({ addressId: $event })"
        />
        <OrderPaneSelect
          label="Who pays"
          :value="item.payerId"
          :options="payerOptions"
          :default-id="projectDefaults.payerId"
          empty="Nobody set"
          test-id="order-pane-payer"
          @change="save({ payerId: $event })"
        />
        <OrderPaneSelect
          label="Requested by"
          :value="item.requestedByUserId"
          :options="peopleOptions"
          empty="Nobody"
          test-id="order-pane-requester"
          @change="save({ requestedByUserId: $event })"
        />
        <div v-if="item.status !== 'wanted'" class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
          <span class="text-muted-foreground">Order number</span>
          <Input
            :model-value="item.orderNumber || ''"
            placeholder="Matches shipping emails"
            class="h-7 font-mono text-xs"
            aria-label="Order number"
            data-testid="order-pane-number"
            :disabled="!item.orderId"
            @change="saveOrderNumber($event.target.value.trim())"
          />
        </div>
      </div>

      <OrderParcels
        v-if="item.status !== 'wanted'"
        :key="item.id"
        :item="item"
        :order="order"
        :siblings="siblings"
        :live="liveTracking"
        @changed="$emit('changed')"
      />

      <div>
        <div class="mb-1.5 text-xs text-muted-foreground">Note</div>
        <Textarea
          :model-value="item.note"
          rows="3"
          placeholder="Add a note…"
          class="min-h-16 text-[13px]"
          aria-label="Note"
          data-testid="order-pane-note"
          @change="save({ note: $event.target.value })"
        />
      </div>

      <div class="space-y-1 text-xs">
        <div class="text-muted-foreground">History</div>
        <p v-for="line in history" :key="line" class="flex gap-2">
          <span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-border" />{{ line }}
        </p>
      </div>

      <Button
        variant="ghost"
        size="sm"
        class="text-muted-foreground hover:text-destructive"
        data-testid="order-pane-delete"
        @click="$emit('action', 'delete')"
      >
        <Icon name="lucide:trash-2" class="mr-1.5 h-3.5 w-3.5" />
        Delete
      </Button>
    </div>

    <div class="flex shrink-0 gap-2 border-t p-3">
      <template v-if="item.status === 'wanted'">
        <Button
          variant="outline"
          class="flex-1"
          :disabled="!item.url"
          data-testid="order-pane-cart"
          @click="$emit('action', 'cart')"
        >
          <Icon name="lucide:shopping-cart" class="mr-1.5 h-4 w-4" />
          {{ cartLabel }}
        </Button>
        <Button class="flex-1" data-testid="order-pane-ordered" @click="$emit('action', 'ordered')"
          >Mark ordered</Button
        >
      </template>
      <template v-else-if="item.status === 'ordered'">
        <Button variant="outline" class="flex-1" @click="$emit('action', 'wanted')">Not ordered</Button>
        <Button class="flex-1" data-testid="order-pane-received" @click="$emit('action', 'received')">Received</Button>
      </template>
      <Button v-else variant="outline" class="flex-1" @click="$emit('action', 'wanted')">Order again</Button>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import {
  displayStatus,
  formatMoney,
  lineTotalMinor,
  parsePriceToMinor,
  storeHasCartLink,
  storeName,
} from '~/lib/orders'

function ago(iso) {
  if (!iso) return ''
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}

export default {
  name: 'OrderItemPane',
  props: {
    item: { type: Object, required: true },
    position: { type: String, default: '' },
    projects: { type: Array, default: () => [] },
    people: { type: Array, default: () => [] },
    addresses: { type: Array, default: () => [] },
    payers: { type: Array, default: () => [] },
    defaults: { type: Object, default: () => ({}) },
    meId: { type: String, default: null },
    /** The order the item was bought in, with its parcels. */
    order: { type: Object, default: null },
    /** The order's items the person can see. */
    siblings: { type: Array, default: () => [] },
    liveTracking: { type: Boolean, default: false },
    /** Saves a patch; resolves with the saved item. */
    onSave: { type: Function, required: true },
  },
  emits: ['close', 'step', 'action', 'refreshed', 'changed'],
  data() {
    return { imageFailed: false, refreshing: false }
  },
  computed: {
    total() {
      return lineTotalMinor(this.item)
    },
    priceNote() {
      if (this.item.unitPriceMinor == null) return 'no price yet'
      const each =
        this.item.quantity > 1
          ? `${this.item.quantity} × ${formatMoney(this.item.unitPriceMinor, this.item.currency)}`
          : 'estimate'
      return this.item.priceCheckedAt ? `${each} · checked ${ago(this.item.priceCheckedAt)}` : each
    },
    unitPriceText() {
      if (this.item.unitPriceMinor == null) return ''
      const value = this.item.unitPriceMinor / 100
      return Number.isInteger(value) ? String(value) : value.toFixed(2)
    },
    projectName() {
      return this.projects.find((p) => p.id === this.item.projectId)?.name || ''
    },
    projectDefaults() {
      return this.defaults[this.item.projectId] || {}
    },
    addressOptions() {
      return this.addresses.map((a) => ({ id: a.id, label: a.label }))
    },
    payerOptions() {
      return this.payers.map((p) => ({ id: p.id, label: p.name }))
    },
    peopleOptions() {
      return this.people.map((p) => ({ id: p.userId, label: p.userId === this.meId ? `${p.name} (you)` : p.name }))
    },
    claimedByOther() {
      return displayStatus(this.item) === 'ordering' && this.item.claimedByUserId !== this.meId
    },
    claimerName() {
      return this.personName(this.item.claimedByUserId) || 'Someone'
    },
    claimAge() {
      return ago(this.item.claimedAt)
    },
    steps() {
      const status = displayStatus(this.item)
      const order = ['wanted', 'ordering', 'ordered', 'received']
      const at = order.indexOf(status)
      const orderingLabel =
        status === 'ordering'
          ? this.item.claimedByUserId === this.meId
            ? 'You are ordering'
            : `${this.claimerName} ordering`
          : 'Ordering'
      const labels = { wanted: 'Wanted', ordering: orderingLabel, ordered: 'Ordered', received: 'Received' }
      return order.map((key, index) => ({
        key,
        label: labels[key],
        state: index < at ? 'done' : index === at ? 'now' : 'todo',
      }))
    },
    cartLabel() {
      return storeHasCartLink(this.item.storeKey)
        ? `Add to ${storeName(this.item.storeKey)} cart`
        : `Open on ${storeName(this.item.storeKey)}`
    },
    history() {
      const lines = []
      const item = this.item
      if (item.receivedAt) lines.push(`Received ${ago(item.receivedAt)}`)
      if (item.orderedAt) {
        lines.push(
          `${this.personName(item.orderedByUserId) || 'Someone'} ordered it ${ago(item.orderedAt)}${
            item.orderNumber ? ` (${item.orderNumber})` : ''
          }`
        )
      }
      if (item.claimedAt) lines.push(`${this.claimerName} started ordering ${ago(item.claimedAt)}`)
      lines.push(`${this.personName(item.createdByUserId) || 'Someone'} added it ${ago(item.createdAt)}`)
      return lines
    },
  },
  watch: {
    'item.id'() {
      this.imageFailed = false
    },
    'item.imageUrl'() {
      this.imageFailed = false
    },
  },
  methods: {
    displayStatus,
    formatMoney,
    storeName,
    personName(userId) {
      if (!userId) return ''
      if (userId === this.meId) return 'You'
      return (this.people.find((p) => p.userId === userId)?.name || '').split(' ')[0]
    },
    async save(patch) {
      try {
        await this.onSave(this.item, patch)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save'))
      }
    },
    saveNumber(field, raw) {
      const value = Math.round(Number(raw))
      if (!Number.isFinite(value) || value < 1 || value === this.item[field]) return
      this.save({ [field]: value })
    },
    savePrice(raw) {
      const text = String(raw).trim()
      const minor = text ? parsePriceToMinor(text) : null
      if (text && minor == null) return
      if (minor === this.item.unitPriceMinor) return
      this.save({ unitPriceMinor: minor })
    },
    async saveOrderNumber(orderNumber) {
      if (orderNumber === (this.item.orderNumber || '')) return
      try {
        await $fetch(`/api/orders/purchases/${encodeURIComponent(this.item.orderId)}`, {
          method: 'PATCH',
          body: { orderNumber: orderNumber || null },
        })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the order number'))
      }
      this.$emit('changed')
    },
    async refresh() {
      this.refreshing = true
      try {
        const response = await $fetch(
          `/api/orders/projects/${encodeURIComponent(this.item.projectId)}/items/${encodeURIComponent(this.item.id)}/refresh`,
          { method: 'POST' }
        )
        this.$emit('refreshed', response.data.item)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not check the price'))
      } finally {
        this.refreshing = false
      }
    },
  },
}
</script>
