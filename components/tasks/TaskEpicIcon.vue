<template>
  <span
    class="inline-grid shrink-0 place-items-center rounded-[5px] bg-chart-3/20 text-chart-3"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <Icon
      name="lucide:diamond"
      :style="{ width: `${Math.round(size * 0.6)}px`, height: `${Math.round(size * 0.6)}px` }"
    />
  </span>
</template>

<script>
/** The epic mark (Stage 12J): a diamond on a tinted square, next to epic titles and in epic lists. */
export default {
  name: 'TaskEpicIcon',
  props: {
    size: { type: Number, default: 18 },
  },
}
</script>
