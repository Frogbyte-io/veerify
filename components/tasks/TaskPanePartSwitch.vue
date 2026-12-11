<template>
  <Switch
    :model-value="on"
    class="shrink-0"
    :aria-label="`Show ${label}`"
    :data-testid="`task-pane-part-${part}`"
    @update:model-value="$emit('toggle', part)"
  />
</template>

<script>
/** One field or section's switch in the task pane's Choose fields… mode (#230). */
export default {
  name: 'TaskPanePartSwitch',
  props: {
    part: { type: String, required: true },
    label: { type: String, required: true },
    on: { type: Boolean, default: true },
  },
  emits: ['toggle'],
}
</script>
