<template>
  <Empty class="border md:p-10" role="alert">
    <EmptyHeader class="max-w-md">
      <Icon name="lucide:alert-circle" class="h-6 w-6 text-destructive" />
      <EmptyTitle class="text-[15px] font-semibold">{{ title }}</EmptyTitle>
      <EmptyDescription v-if="message">{{ message }}</EmptyDescription>
    </EmptyHeader>
    <EmptyContent>
      <Button variant="outline" @click="$emit('retry')">
        <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
        Try again
      </Button>
    </EmptyContent>
  </Empty>
</template>

<script>
/** The one error state of the marketing pages: the reason and a retry. */
export default {
  name: 'MarketingLoadError',

  props: {
    title: { type: String, default: 'Something went wrong' },
    message: { type: String, default: '' },
  },

  emits: ['retry'],
}
</script>
