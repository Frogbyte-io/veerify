<template>
  <div class="shrink-0">
    <Popover v-if="!phone" v-model:open="open">
      <PopoverTrigger as-child>
        <button
          type="button"
          :class="chipClass"
          :aria-label="`${label}: ${summary}`"
          :data-testid="`task-chip-${testid}`"
        >
          <span
            v-if="changed"
            class="h-1.5 w-1.5 rounded-full bg-primary"
            :data-testid="`task-chip-${testid}-changed`"
          />
          <span>{{ text }}</span>
          <Icon name="lucide:chevron-down" class="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent class="w-64 p-0" align="start">
        <TaskFilterOptions
          :options="options"
          :value="value"
          :multiple="multiple"
          :searchable="searchable"
          :loading="loading"
          :error="error"
          :testid="testid"
          @choose="choose"
          @retry="$emit('load')"
        />
      </PopoverContent>
    </Popover>
    <template v-else>
      <button
        type="button"
        :class="chipClass"
        :aria-label="`${label}: ${summary}`"
        :data-testid="`task-chip-${testid}`"
        @click="open = true"
      >
        <span v-if="changed" class="h-1.5 w-1.5 rounded-full bg-primary" :data-testid="`task-chip-${testid}-changed`" />
        <span>{{ text }}</span>
        <Icon name="lucide:chevron-down" class="h-3 w-3 opacity-60" />
      </button>
      <Sheet :open="open" @update:open="open = $event">
        <!-- No search focus on open (the keyboard would cover the list); with the keyboard up the sheet sits on it. -->
        <SheetContent
          side="bottom"
          class="max-h-[80dvh] gap-2 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
          :style="sheetStyle"
          :data-testid="`task-chip-${testid}-sheet`"
          @open-auto-focus="keepKeyboardClosed"
        >
          <SheetHeader class="px-4 pb-0 pt-4 text-left">
            <SheetTitle>{{ label }}</SheetTitle>
            <SheetDescription class="sr-only">Choose a {{ label.toLowerCase() }} filter</SheetDescription>
          </SheetHeader>
          <TaskFilterOptions
            :options="options"
            :value="value"
            :multiple="multiple"
            :searchable="searchable"
            :loading="loading"
            :error="error"
            :testid="testid"
            class="min-h-0 flex-1"
            fill
            @choose="choose"
            @retry="$emit('load')"
          />
        </SheetContent>
      </Sheet>
    </template>
  </div>
</template>

<script>
import { watchPhoneScreen, watchVisualViewport } from '~/lib/task-page-screen'
import { keepKeyboardClosed } from '~/lib/touch-focus'

/**
 * One filter of the Tasks page as a chip: a popover on wider screens, a bottom sheet on phones (its search waits
 * for a tap there, so the keyboard does not cover the list). `options` are
 * `{ value, label, hint? }`; with `multiple` the value is a comma-separated set and the picker stays open. Asks its
 * parent to `load` its options the first time it opens (people, labels and epics are fetched on demand).
 */
export default {
  name: 'TaskFilterChip',
  props: {
    label: { type: String, required: true },
    value: { type: String, default: '' },
    options: { type: Array, default: () => [] },
    /** The value that means "no filter" (shown as the label). */
    emptyValue: { type: String, default: '' },
    multiple: { type: Boolean, default: false },
    /** Shows `Label: value` when set (labels, sort, grouping), like a mobile issues list. */
    showLabel: { type: Boolean, default: false },
    /** Not a filter (grouping, sort): shows its value without the active style. */
    neutral: { type: Boolean, default: false },
    searchable: { type: Boolean, default: false },
    changed: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    error: { type: String, default: '' },
    testid: { type: String, required: true },
  },
  emits: ['update', 'load'],
  data() {
    // The visible viewport while the phone sheet is open (`inset`: the on-screen keyboard).
    return { open: false, phone: false, viewport: null }
  },
  computed: {
    chipClass() {
      return [
        'inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[13px] transition-colors hover:bg-muted',
        this.active && !this.neutral
          ? 'border-transparent bg-primary-soft font-semibold text-primary'
          : 'bg-background text-foreground',
      ]
    },
    active() {
      return this.value !== this.emptyValue
    },
    summary() {
      if (this.multiple) {
        const ids = this.value ? this.value.split(',') : []
        if (ids.length === 1) return this.labelOf(ids[0])
        return `${this.label} · ${ids.length}`
      }
      return this.labelOf(this.value)
    },
    /** With the keyboard up the sheet rests on it and fits what is left of the screen, so the list stays in view. */
    sheetStyle() {
      const viewport = this.viewport
      if (!viewport || viewport.inset < 1) return undefined
      return { bottom: `${viewport.inset}px`, maxHeight: `${Math.max(160, viewport.height - 24)}px`, paddingBottom: 0 }
    },
    text() {
      if (!this.active) return this.label
      return this.showLabel ? `${this.label}: ${this.summary}` : this.summary
    },
  },
  watch: {
    open(value) {
      if (value) this.$emit('load')
      this.stopViewport?.()
      this.stopViewport = null
      this.viewport = null
      if (value && this.phone) this.stopViewport = watchVisualViewport((viewport) => (this.viewport = viewport))
    },
  },
  mounted() {
    // Follows the breakpoint: crossing it closes an open picker, which then opens in the new form.
    this.stopWatchingScreen = watchPhoneScreen((phone) => {
      if (phone !== this.phone) this.open = false
      this.phone = phone
    })
  },
  beforeUnmount() {
    this.stopWatchingScreen?.()
    this.stopViewport?.()
  },
  methods: {
    keepKeyboardClosed,
    labelOf(value) {
      return this.options.find((option) => option.value === value)?.label ?? this.label
    },
    choose(value) {
      if (!this.multiple) {
        this.$emit('update', value)
        this.open = false
        return
      }
      if (value === '' || value === 'none') {
        this.$emit('update', value)
        return
      }
      const ids = new Set((this.value && this.value !== 'none' ? this.value.split(',') : []).filter(Boolean))
      if (ids.has(value)) ids.delete(value)
      else ids.add(value)
      this.$emit('update', [...ids].sort().join(','))
    },
  },
}
</script>
