<template>
  <span
    class="grid shrink-0 place-items-center rounded-[4px] font-semibold text-white"
    :class="small ? 'h-4 w-4 text-[9px]' : 'h-[18px] w-[18px] text-[10px]'"
    :style="{ background: storeColor(storeKey), opacity: dim ? 0.45 : 1 }"
    aria-hidden="true"
    >{{ storeInitial(storeKey) }}</span
  >
</template>

<script>
import { storeColor, storeInitial } from '~/lib/orders'

/** The store's letter in its colour. */
export default {
  name: 'OrderStoreBadge',
  props: {
    storeKey: { type: String, default: null },
    small: { type: Boolean, default: false },
    dim: { type: Boolean, default: false },
  },
  methods: { storeColor, storeInitial },
}
</script>
