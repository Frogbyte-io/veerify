<template>
  <div
    class="flex items-start gap-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-sm"
    title="Written by AI from the description"
    data-testid="task-description-summary"
  >
    <Icon name="lucide:sparkles" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
    <p class="min-w-0">
      <span class="mr-1 text-xs font-medium text-muted-foreground">Summary</span>
      <span class="break-words" data-testid="task-description-summary-text">{{ summary.text }}</span>
    </p>
  </div>
</template>

<script>
/**
 * The AI summary of a long task description (Stage 12K): one or two sentences above the clamped description, marked as
 * written by AI. Plain text only (the summary is model output and never rendered as markdown or HTML).
 */
export default {
  name: 'TaskDescriptionSummary',
  props: {
    /** `{ text, generatedAt }` from the task DTO. */
    summary: { type: Object, required: true },
  },
}
</script>
