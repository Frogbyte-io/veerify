<template>
  <Sheet v-if="!docked" :open="open" @update:open="(value) => !value && $emit('close')">
    <SheetContent
      side="right"
      class="flex h-full w-full flex-col gap-0 p-0 sm:max-w-xl [&>button.absolute]:hidden"
      :style="sheetStyle"
      data-testid="task-detail-panel"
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
}
</script>
