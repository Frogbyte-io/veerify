<template>
  <ListboxItem
    :value="value"
    data-slot="command-item"
    class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground"
    @select="$emit('select', $event)"
  >
    <slot />
  </ListboxItem>
</template>

<script>
import { ListboxItem } from 'reka-ui'

/**
 * A command palette search result: looks and navigates like `CommandItem` (arrows, Enter), but the typed text does
 * not filter it. The palette searched for that text already, so spaces around it or a query longer than the search
 * takes never hide a result.
 */
export default {
  name: 'CommandSearchItem',
  components: { ListboxItem },
  props: {
    value: { type: String, required: true },
  },
  emits: ['select'],
}
</script>
