<template>
  <div class="min-w-0 max-w-full">
    <Popover v-if="!phone" v-model:open="open">
      <PopoverTrigger as-child>
        <button
          type="button"
          :class="chipClass"
          :disabled="disabled"
          :title="hint"
          :aria-label="ariaLabel"
          :data-testid="testid"
          :data-empty="empty ? 'true' : undefined"
        >
          <slot />
          <Icon
            v-if="variant === 'chip'"
            name="lucide:chevron-down"
            class="h-3 w-3 shrink-0 opacity-60"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent :class="['p-0', width]" align="start" :data-testid="`${testid}-picker`">
        <slot name="picker" :close="close" :phone="false" />
      </PopoverContent>
    </Popover>
    <template v-else>
      <button
        type="button"
        :class="chipClass"
        :disabled="disabled"
        :aria-label="ariaLabel"
        :data-testid="testid"
        :data-empty="empty ? 'true' : undefined"
        @click="open = true"
      >
        <slot />
        <Icon
          v-if="variant === 'chip'"
          name="lucide:chevron-down"
          class="h-3 w-3 shrink-0 opacity-60"
          aria-hidden="true"
        />
      </button>
      <Sheet :open="open" @update:open="open = $event">
        <SheetContent
          side="bottom"
          class="max-h-[80dvh] gap-2 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
          :data-testid="`${testid}-picker`"
          @open-auto-focus="keepKeyboardClosed"
        >
          <SheetHeader class="px-4 pb-0 pt-4 text-left">
            <SheetTitle>{{ title }}</SheetTitle>
            <SheetDescription class="sr-only">{{ hint }}</SheetDescription>
          </SheetHeader>
          <div class="flex min-h-0 flex-1 flex-col">
            <slot name="picker" :close="close" :phone="true" />
          </div>
        </SheetContent>
      </Sheet>
    </template>
  </div>
</template>

<script>
import { watchPhoneScreen } from '~/lib/task-page-screen'
import { keepKeyboardClosed } from '~/lib/touch-focus'

/**
 * One property of the task panel's header as a chip (Stage 12L): a bordered pill with a chevron that opens its picker,
 * a popover on wider screens and a bottom sheet on phones (like the list's filter chips). `empty` draws it dashed
 * (`+ Due date`), so missing information is visible and one click away. The `picker` slot gets `close`.
 */
export default {
  name: 'TaskPropertyChip',
  props: {
    /** Tooltip and the sheet's description: "Change status". */
    hint: { type: String, required: true },
    /** The phone sheet's title: "Status". */
    title: { type: String, required: true },
    /** What a screen reader hears: "Status: Todo. Change status". */
    ariaLabel: { type: String, required: true },
    empty: { type: Boolean, default: false },
    /** `chip`: a bordered pill with a chevron. `link`: muted text that underlines on hover (the context line). */
    variant: { type: String, default: 'chip' },
    disabled: { type: Boolean, default: false },
    testid: { type: String, required: true },
    /** The popover's width class. */
    width: { type: String, default: 'w-60' },
  },
  emits: ['open'],
  data() {
    return { open: false, phone: false }
  },
  computed: {
    chipClass() {
      if (this.variant === 'link') {
        return [
          'inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-2 sm:h-6',
          'hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'disabled:cursor-default disabled:opacity-60',
          this.empty ? 'border border-dashed px-1.5' : '',
        ]
      }
      return [
        'inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[13px] transition-colors sm:h-7',
        'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:cursor-default disabled:opacity-60',
        this.empty ? 'border-dashed text-muted-foreground hover:text-foreground' : 'bg-background text-foreground',
      ]
    },
  },
  watch: {
    open(value) {
      if (value) this.$emit('open')
    },
  },
  mounted() {
    // Crossing the phone breakpoint closes an open picker, which then opens in the other form.
    this.stopWatchingScreen = watchPhoneScreen((phone) => {
      if (phone !== this.phone) this.open = false
      this.phone = phone
    })
  },
  beforeUnmount() {
    this.stopWatchingScreen?.()
  },
  methods: {
    keepKeyboardClosed,
    close() {
      this.open = false
    },
  },
}
</script>
