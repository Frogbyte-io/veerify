<template>
  <!-- Eye button shown next to menu entries while editing the menu (sidebar, More sheet). -->
  <button
    type="button"
    :aria-pressed="String(!hidden)"
    :aria-label="hidden ? `Show ${label}` : `Hide ${label}`"
    :title="hidden ? 'Show in menu' : 'Hide from menu'"
    data-testid="nav-visibility-toggle"
    class="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
    @click.stop.prevent="$emit('toggle')"
  >
    <Icon :name="hidden ? 'lucide:eye-off' : 'lucide:eye'" class="size-4" />
  </button>
</template>

<script>
export default {
  name: 'NavVisibilityToggle',
  props: {
    hidden: { type: Boolean, default: false },
    label: { type: String, required: true },
  },
  emits: ['toggle'],
}
</script>
