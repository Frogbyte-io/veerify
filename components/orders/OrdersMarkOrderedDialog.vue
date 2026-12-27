<template>
  <Dialog :open="items.length > 0" @update:open="(value) => !value && !saving && $emit('close')">
    <DialogContent class="sm:max-w-[440px]" data-testid="orders-mark-ordered-dialog">
      <DialogHeader>
        <DialogTitle>Mark {{ items.length }} {{ items.length === 1 ? 'item' : 'items' }} ordered</DialogTitle>
        <DialogDescription>{{ summary }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-2" @submit.prevent="confirm">
        <Label for="order-number">Order number (optional)</Label>
        <Input
          id="order-number"
          v-model="orderNumber"
          placeholder="#302-4418867"
          autocomplete="off"
          data-testid="orders-order-number"
        />
        <template v-if="oneStore">
          <Label for="order-tracking" class="pt-2">Tracking number or link (optional)</Label>
          <Input
            id="order-tracking"
            v-model="tracking"
            placeholder="Often comes later, by email"
            autocomplete="off"
            data-testid="orders-order-tracking"
          />
          <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
        </template>
      </form>
      <DialogFooter>
        <Button variant="ghost" :disabled="saving" @click="$emit('close')">Cancel</Button>
        <Button :disabled="saving" data-testid="orders-mark-ordered-confirm" @click="confirm">
          <Spinner v-if="saving" class="mr-1.5 h-3.5 w-3.5" />
          Mark ordered
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { formatTotals, storeName } from '~/lib/orders'

export default {
  name: 'OrdersMarkOrderedDialog',
  props: {
    items: { type: Array, default: () => [] },
    saving: { type: Boolean, default: false },
  },
  emits: ['close', 'confirm'],
  data() {
    return { orderNumber: '', tracking: '' }
  },
  computed: {
    /** Each store is its own order. */
    oneStore() {
      return new Set(this.items.map((item) => item.storeKey)).size === 1
    },
    summary() {
      const stores = [...new Set(this.items.map((item) => storeName(item.storeKey)))]
      const priced = this.items.some((item) => item.unitPriceMinor != null)
      return `${stores.join(', ')}${priced ? ` · about ${formatTotals(this.items)}` : ''}. Saved as ordered by you, today.`
    },
  },
  watch: {
    items() {
      this.orderNumber = ''
      this.tracking = ''
    },
  },
  methods: {
    confirm() {
      this.$emit('confirm', {
        orderNumber: this.orderNumber.trim() || null,
        tracking: this.oneStore ? this.tracking.trim() || null : null,
      })
    },
  },
}
</script>
