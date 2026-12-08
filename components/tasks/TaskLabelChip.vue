<template>
  <span
    class="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-foreground"
    :title="label.name"
    :data-testid="`task-label-chip-${label.name}`"
  >
    <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: label.color }" aria-hidden="true" />
    <span class="truncate">{{ label.name }}</span>
    <button
      v-if="removable"
      type="button"
      class="-mr-1 rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      :aria-label="`Remove label ${label.name}`"
      :disabled="disabled"
      :data-testid="`task-label-remove-${label.name}`"
      @click.stop="$emit('remove', label)"
    >
      <Icon name="lucide:x" class="h-3 w-3" />
    </button>
  </span>
</template>

<script>
/**
 * A task label: a coloured dot and the name in normal text colour, so any colour reads in light and dark mode.
 * The name is untrusted text and is only ever rendered as text.
 */
export default {
  name: 'TaskLabelChip',
  props: {
    label: { type: Object, required: true },
    removable: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['remove'],
}
</script>
