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
import { formatMoney, lineTotalMinor, storeName } from '~/lib/orders'

export default {
  name: 'OrdersMarkOrderedDialog',
  props: {
    items: { type: Array, default: () => [] },
    saving: { type: Boolean, default: false },
  },
  emits: ['close', 'confirm'],
  data() {
    return { orderNumber: '' }
  },
  computed: {
    summary() {
      const stores = [...new Set(this.items.map((item) => storeName(item.storeKey)))]
      const total = this.items.reduce((sum, item) => sum + (lineTotalMinor(item) ?? 0), 0)
      return `${stores.join(', ')} · about ${formatMoney(total, this.items[0]?.currency || 'NOK')}. Saved as ordered by you, today.`
    },
  },
  watch: {
    items() {
      this.orderNumber = ''
    },
  },
  methods: {
    confirm() {
      this.$emit('confirm', this.orderNumber.trim() || null)
    },
  },
}
</script>
