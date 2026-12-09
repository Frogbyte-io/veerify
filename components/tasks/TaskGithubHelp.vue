<template>
  <Popover>
    <PopoverTrigger as-child>
      <button
        type="button"
        class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="`About ${topic}`"
        :data-testid="testid"
      >
        <Icon name="lucide:circle-help" class="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent
      class="w-80 space-y-2 text-sm leading-snug"
      align="start"
      :data-testid="testid && `${testid}-content`"
    >
      <p class="font-medium">{{ topic }}</p>
      <div class="space-y-2 text-muted-foreground"><slot /></div>
    </PopoverContent>
  </Popover>
</template>

<script>
/** A small "?" button next to a setting; the longer explanation opens in a popover (Stage 07C settings dialogs). */
export default {
  name: 'TaskGithubHelp',
  props: {
    /** What the explanation is about; also the button's accessible name. */
    topic: { type: String, required: true },
    testid: { type: String, default: '' },
  },
}
</script>
