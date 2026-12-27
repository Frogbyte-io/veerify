<template>
  <!-- The parcels of an item's order: status, news, the carrier's page, and adding a tracking number. -->
  <div data-testid="order-parcels">
    <div class="mb-1.5 text-xs text-muted-foreground">Parcels</div>
    <ul v-if="shipments.length" class="mb-2 divide-y border-y text-[13px]">
      <li v-for="shipment in shipments" :key="shipment.id" class="space-y-1 py-2" data-testid="order-parcel">
        <div class="flex items-center gap-2">
          <Badge v-if="showsStatus(shipment)" :variant="variants[shipment.status]" data-testid="order-parcel-status">
            {{ labels[shipment.status] }}
          </Badge>
          <a
            :href="shipment.url"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex min-w-0 items-center gap-1 underline-offset-2 hover:underline"
            data-testid="order-parcel-link"
          >
            <span class="truncate"
              >{{ shipment.carrier ? `${shipment.carrierName} · ` : ''
              }}<span class="font-mono text-xs">{{ shipment.trackingNumber }}</span></span
            >
            <Icon name="lucide:arrow-up-right" class="h-3 w-3 shrink-0" />
          </a>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="ml-auto h-7 w-7 shrink-0"
                :aria-label="`Actions for ${shipment.trackingNumber}`"
                :disabled="busy"
                data-testid="order-parcel-menu"
              >
                <Icon name="lucide:ellipsis" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-52">
              <DropdownMenuItem
                v-if="shipment.status !== 'delivered'"
                data-testid="order-parcel-delivered"
                @select="change(shipment, { delivered: true })"
              >
                Mark received
              </DropdownMenuItem>
              <DropdownMenuItem
                v-if="shipment.carrier"
                data-testid="order-parcel-change-carrier"
                @select="pickingId = shipment.id"
              >
                Change carrier
              </DropdownMenuItem>
              <template v-if="siblings.length > 1">
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Items in it</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  v-for="sibling in siblings"
                  :key="sibling.id"
                  :model-value="has(shipment, sibling.id)"
                  :disabled="busy"
                  @select.prevent
                  @update:model-value="toggleItem(shipment, sibling.id)"
                >
                  <span class="truncate">{{ sibling.name }}</span>
                </DropdownMenuCheckboxItem>
              </template>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                data-testid="order-parcel-remove"
                @select="send(shipment, { method: 'DELETE' })"
              >
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Select
          v-if="!shipment.carrier || pickingId === shipment.id"
          :model-value="shipment.carrier || undefined"
          :disabled="busy"
          @update:model-value="pickCarrier(shipment, $event)"
        >
          <SelectTrigger class="h-7 w-full text-[13px]" aria-label="Carrier" data-testid="order-parcel-carrier">
            <SelectValue placeholder="Pick the carrier" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="carrier in carriers" :key="carrier.key" :value="carrier.key">{{
              carrier.name
            }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="contents(shipment)" class="truncate text-xs text-muted-foreground">{{ contents(shipment) }}</p>
        <p v-if="expected(shipment)" class="text-xs">Expected {{ expected(shipment) }}</p>
        <p v-if="shipment.trackingError" class="text-xs text-warning" data-testid="order-parcel-error">
          {{ shipment.trackingError }}
        </p>
        <details v-if="shipment.events.length" class="text-xs text-muted-foreground">
          <summary class="cursor-pointer">{{ eventLine(shipment.events[0]) }}</summary>
          <p v-for="(event, index) in shipment.events.slice(1)" :key="index" class="mt-1 pl-3">
            {{ eventLine(event) }}
          </p>
        </details>
      </li>
    </ul>
    <form class="flex gap-2" @submit.prevent="add">
      <Input
        v-model="tracking"
        placeholder="Tracking number or link"
        class="h-7 min-w-0 flex-1 text-[13px]"
        aria-label="Tracking number or link"
        autocomplete="off"
        data-testid="order-parcel-input"
      />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        class="h-7"
        :disabled="busy || !tracking.trim()"
        data-testid="order-parcel-add"
        >Add</Button
      >
    </form>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { ORDER_CARRIERS, SHIPMENT_STATUS_LABELS, SHIPMENT_STATUS_VARIANTS, shipmentHasItem } from '~/lib/order-tracking'

const day = (iso, options) => new Date(iso).toLocaleString('en-GB', options)

export default {
  name: 'OrderParcels',
  props: {
    item: { type: Object, required: true },
    order: { type: Object, default: null },
    siblings: { type: Array, default: () => [] },
    /** Whether the carriers are asked for news. */
    live: { type: Boolean, default: false },
  },
  emits: ['changed'],
  data() {
    return {
      tracking: '',
      busy: false,
      pickingId: null,
      carriers: ORDER_CARRIERS,
      labels: SHIPMENT_STATUS_LABELS,
      variants: SHIPMENT_STATUS_VARIANTS,
    }
  },
  computed: {
    /** Parcels with this item first; the order's others follow. */
    shipments() {
      const all = this.order?.shipments || []
      return [
        ...all.filter((shipment) => this.has(shipment, this.item.id)),
        ...all.filter((shipment) => !this.has(shipment, this.item.id)),
      ]
    },
  },
  methods: {
    has: shipmentHasItem,
    showsStatus(shipment) {
      return shipment.status !== 'pending' || (this.live && !shipment.trackingError)
    },
    contents(shipment) {
      if (this.siblings.length < 2) return ''
      const inside = this.siblings.filter((sibling) => shipmentHasItem(shipment, sibling.id))
      return inside.length === this.siblings.length
        ? `All ${inside.length} items`
        : inside.map((sibling) => sibling.name).join(', ')
    },
    expected(shipment) {
      if (!shipment.expectedAt || shipment.status === 'delivered') return ''
      return day(shipment.expectedAt, { weekday: 'short', day: 'numeric', month: 'short' })
    },
    eventLine(event) {
      const at = event.at ? day(event.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
      return [at, event.text, event.place].filter(Boolean).join(' · ')
    },
    toggleItem(shipment, itemId) {
      const ids = this.siblings
        .map((sibling) => sibling.id)
        .filter((id) => shipmentHasItem(shipment, id) !== (id === itemId))
      if (!ids.length) {
        toast.error('A parcel needs at least one item')
        return
      }
      this.change(shipment, { itemIds: ids })
    },
    pickCarrier(shipment, carrier) {
      this.pickingId = null
      if (carrier !== shipment.carrier) this.change(shipment, { carrier })
    },
    change(shipment, body) {
      return this.send(shipment, { method: 'PATCH', body })
    },
    async send(shipment, options) {
      this.busy = true
      try {
        await $fetch(`/api/orders/shipments/${encodeURIComponent(shipment.id)}`, options)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the parcel'))
      } finally {
        this.busy = false
        this.$emit('changed')
      }
    },
    async add() {
      if (this.busy) return
      this.busy = true
      try {
        await $fetch(`/api/orders/items/${encodeURIComponent(this.item.id)}/shipments`, {
          method: 'POST',
          body: { tracking: this.tracking.trim() },
        })
        this.tracking = ''
        this.$emit('changed')
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the tracking number'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
