<template>
  <ListboxGroup data-slot="command-group" class="overflow-hidden p-1 text-foreground">
    <ListboxGroupLabel data-slot="command-group-heading" class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
      {{ heading }}
    </ListboxGroupLabel>
    <slot />
  </ListboxGroup>
</template>

<script>
import { ListboxGroup, ListboxGroupLabel } from 'reka-ui'

/**
 * A group of command palette search results. Unlike `CommandGroup` it is not filtered by the typed text: its items
 * are already the answer for that text (`CommandSearchItem`).
 */
export default {
  name: 'CommandSearchGroup',
  components: { ListboxGroup, ListboxGroupLabel },
  props: {
    heading: { type: String, required: true },
  },
}
</script>
