<template>
  <Dialog :open="items.length > 0" @update:open="(value) => !value && $emit('close')">
    <DialogContent class="flex max-h-[90dvh] flex-col sm:max-w-[560px]" data-testid="orders-cart-dialog">
      <DialogHeader>
        <DialogTitle>Add {{ items.length }} {{ items.length === 1 ? 'item' : 'items' }} to cart</DialogTitle>
        <DialogDescription>
          Your cart lives in your own browser, so each store opens in a new tab. The items show as "You're ordering" so
          nobody orders them twice.
        </DialogDescription>
      </DialogHeader>

      <div class="-mx-6 min-h-0 flex-1 overflow-y-auto border-y">
        <div
          v-for="group in groups"
          :key="group.key"
          class="flex items-start gap-3 border-t px-6 py-3 first:border-t-0"
          :data-testid="`orders-cart-store-${group.storeKey || 'none'}`"
        >
          <OrderStoreBadge :store-key="group.storeKey" class="mt-0.5" />
          <div class="min-w-0 flex-1 text-[13px]">
            <div>
              <span class="font-semibold">{{ storeName(group.storeKey) }}</span>
              <span class="text-muted-foreground">
                · {{ group.items.length }} {{ group.items.length === 1 ? 'item' : 'items' }} ·
              </span>
              <span class="font-mono tabular-nums">{{ group.total }}</span>
            </div>
            <p v-if="group.checkout" class="mt-0.5 text-xs text-muted-foreground">{{ group.checkout }}</p>
            <p class="mt-0.5 text-xs text-muted-foreground">{{ group.how }}</p>
            <p class="mt-1 truncate text-xs text-muted-foreground">{{ group.names }}</p>
          </div>
          <Button
            size="sm"
            :variant="group.done ? 'outline' : 'default'"
            :disabled="group.disabled"
            :data-testid="`orders-cart-open-${group.storeKey || 'none'}`"
            @click="open(group)"
          >
            {{ group.button }}
          </Button>
        </div>
      </div>

      <DialogFooter class="items-center gap-2 sm:justify-between">
        <span class="text-xs text-muted-foreground">When the order is placed, come back and mark it ordered.</span>
        <div class="flex gap-2">
          <Button variant="ghost" @click="$emit('close')">Close</Button>
          <Button
            data-testid="orders-cart-mark-ordered"
            @click="
              $emit(
                'ordered',
                items.map((item) => item.id)
              )
            "
          >
            Mark ordered…
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { cartPlanFor, formatTotals, storeName } from '~/lib/orders'

/**
 * Add to cart for the selected wanted items, one row per store (`cartPlanFor`): stores with a cart link open one
 * tab with every item; others open item by item. Opening claims the items (`claim` event).
 */
export default {
  name: 'OrdersCartDialog',
  props: {
    items: { type: Array, default: () => [] },
    addresses: { type: Array, default: () => [] },
    payers: { type: Array, default: () => [] },
  },
  emits: ['close', 'claim', 'ordered'],
  data() {
    return { opened: {} }
  },
  computed: {
    groups() {
      const byStore = new Map()
      for (const item of this.items) {
        // One checkout per store, delivery address and payer
        const key = [item.storeKey || '', item.addressId || '', item.payerId || ''].join('|')
        if (!byStore.has(key)) byStore.set(key, [])
        byStore.get(key).push(item)
      }
      const perStore = new Map()
      for (const items of byStore.values()) perStore.set(items[0].storeKey, (perStore.get(items[0].storeKey) || 0) + 1)
      return [...byStore.entries()].map(([key, items]) => {
        const storeKey = items[0].storeKey || null
        // Same store twice: say which delivery address and payer this checkout is for
        const checkout =
          perStore.get(items[0].storeKey) > 1
            ? [
                `To ${this.addresses.find((a) => a.id === items[0].addressId)?.label || 'no address'}`,
                `paid by ${this.payers.find((p) => p.id === items[0].payerId)?.name || 'nobody set'}`,
              ].join(', ')
            : null
        const plan = cartPlanFor(storeKey, items)
        const steps = (plan.cartUrl ? 1 : 0) + plan.oneByOne.length
        const done = this.opened[key] || 0
        let how
        if (!steps) how = 'No links to open. Order these by hand.'
        else if (plan.cartUrl && !plan.oneByOne.length) how = 'One link puts all of them in your cart, with quantities.'
        else if (plan.cartUrl)
          how = `One link adds ${plan.linked.length}; the other ${plan.oneByOne.length} open one at a time.`
        else how = 'No cart link for this store, so the items open one at a time.'
        return {
          storeKey,
          items,
          plan,
          steps,
          done: steps > 0 && done >= steps,
          disabled: steps === 0 || done >= steps,
          how,
          key,
          checkout,
          total: formatTotals(items),
          names: items.map((item) => `×${item.quantity} ${item.name}`).join(' · '),
          button:
            steps === 0
              ? 'Nothing to open'
              : done >= steps
                ? 'Opened ✓'
                : plan.cartUrl && done === 0
                  ? 'Open cart'
                  : steps > 1
                    ? `Open ${done + 1} of ${steps}`
                    : 'Open',
        }
      })
    },
  },
  watch: {
    items() {
      this.opened = {}
    },
  },
  methods: {
    storeName,
    open(group) {
      const key = group.key
      const done = this.opened[key] || 0
      const urls = [...(group.plan.cartUrl ? [group.plan.cartUrl] : []), ...group.plan.oneByOne.map((item) => item.url)]
      const url = urls[done]
      if (!url) return
      window.open(url, '_blank', 'noopener,noreferrer')
      this.opened = { ...this.opened, [key]: done + 1 }
      if (done === 0)
        this.$emit(
          'claim',
          group.items.map((item) => item.id)
        )
    },
  },
}
</script>
