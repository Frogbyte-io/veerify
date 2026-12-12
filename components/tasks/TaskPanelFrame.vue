<template>
  <Sheet v-if="!docked" :open="open" @update:open="(value) => !value && $emit('close')">
    <SheetContent
      side="right"
      class="flex h-full w-full flex-col gap-0 p-0 focus:outline-none sm:max-w-xl [&>button.absolute]:hidden"
      :style="sheetStyle"
      tabindex="-1"
      data-testid="task-detail-panel"
      @open-auto-focus="focusSheet"
    >
      <SheetTitle class="sr-only">{{ title }}</SheetTitle>
      <SheetDescription class="sr-only">Task details</SheetDescription>
      <slot />
    </SheetContent>
  </Sheet>
  <section
    v-else
    class="flex h-full min-h-0 flex-col bg-background"
    :aria-label="title"
    data-testid="task-detail-panel"
    data-docked="true"
  >
    <slot />
  </section>
</template>

<script>
/**
 * Where the task panel's content sits (#230): a sheet on the right (full screen on phones), or docked in the Tasks
 * page next to the list, where the page owns its width and the resize handle.
 */
export default {
  name: 'TaskPanelFrame',
  props: {
    docked: { type: Boolean, default: false },
    open: { type: Boolean, default: false },
    /** What assistive technology announces the panel as. */
    title: { type: String, default: 'Task' },
    /** The sheet's size while the on-screen keyboard is up. */
    sheetStyle: { type: Object, default: undefined },
  },
  emits: ['close'],
  methods: {
    /**
     * The sheet itself takes focus when it opens, not its first button: a programmatic focus on the back button drew
     * its focus ring on every open (phones). Tab still reaches the buttons first, and Escape still closes.
     */
    focusSheet(event) {
      event.preventDefault()
      // The event's target is the dialog element (the focus scope); the component's own root is a teleport anchor.
      const el = event.target
      if (el && typeof el.focus === 'function') el.focus({ preventScroll: true })
    },
  },
}
</script>
