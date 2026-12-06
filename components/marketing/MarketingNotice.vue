<template>
  <Empty class="border md:p-10">
    <EmptyHeader>
      <EmptyTitle class="text-[15px] font-semibold">{{ title }}</EmptyTitle>
      <EmptyDescription v-if="$slots.default" class="max-w-md">
        <slot />
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent v-if="$slots.actions" class="flex-row flex-wrap justify-center gap-2">
      <slot name="actions" />
    </EmptyContent>
  </Empty>
</template>

<script>
/** Empty and informational state of the marketing pages (no project, nothing yet, tool off). */
export default {
  name: 'MarketingNotice',

  props: {
    title: { type: String, required: true },
  },
}
</script>
