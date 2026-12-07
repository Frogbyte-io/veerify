<template>
  <Button
    v-if="compact"
    variant="ghost"
    size="icon"
    class="size-9 shrink-0"
    aria-label="Search or run a command"
    aria-haspopup="dialog"
    data-testid="command-palette-trigger"
    @click="open"
  >
    <Icon name="lucide:search" class="size-5" />
  </Button>
  <button
    v-else
    type="button"
    class="flex h-8 w-full max-w-sm items-center gap-2 rounded-md border border-input bg-background px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    aria-haspopup="dialog"
    aria-keyshortcuts="Meta+K Control+K"
    data-testid="command-palette-trigger"
    @click="open"
  >
    <Icon name="lucide:search" class="size-4 shrink-0" />
    <span class="flex-1 truncate text-left">Search or run a command…</span>
    <kbd v-if="modifier" class="rounded border border-b-2 px-1 font-mono text-[10px] leading-4">{{ modifier }}K</kbd>
  </button>
</template>

<script>
import { openCommandPalette, paletteModifierLabel } from '~/lib/command-palette'

/** Opens the command palette: a search field in the desktop header, a search button in the phone top bar. */
export default {
  name: 'CommandPaletteTrigger',
  props: {
    compact: { type: Boolean, default: false },
  },
  data() {
    // Known only in the browser: the hint shows once mounted, so Mac users never see Ctrl.
    return { modifier: '' }
  },
  mounted() {
    const label = paletteModifierLabel(navigator.platform || '')
    this.modifier = label === '⌘' ? '⌘' : 'Ctrl '
  },
  methods: {
    open() {
      openCommandPalette()
    },
  },
}
</script>
