<template>
  <div :class="['flex flex-col', fill ? '' : 'max-h-[60dvh]']" :data-testid="`task-chip-${testid}-options`">
    <div v-if="showSearch" class="border-b p-2">
      <Input
        v-model="search"
        type="search"
        enterkeyhint="search"
        class="h-8"
        placeholder="Search…"
        :data-testid="`task-chip-${testid}-search`"
      />
    </div>
    <div v-if="loading" class="space-y-2 p-3">
      <Skeleton v-for="n in 3" :key="n" class="h-6 w-full" />
    </div>
    <div v-else-if="error" class="flex items-center gap-2 p-3 text-sm text-destructive">
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" @click="$emit('retry')">Retry</Button>
    </div>
    <ul
      v-else
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
      role="listbox"
      :aria-multiselectable="multiple ? 'true' : undefined"
    >
      <li v-for="option in shown" :key="option.value">
        <button
          type="button"
          role="option"
          :aria-selected="isChosen(option.value) ? 'true' : 'false'"
          class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted sm:py-1.5"
          :data-testid="
            optionTestid ? `${optionTestid}${option.value}` : `task-chip-${testid}-option-${option.value || 'any'}`
          "
          @click="$emit('choose', option.value)"
        >
          <Icon
            :name="isChosen(option.value) ? 'lucide:check' : 'lucide:dot'"
            class="h-4 w-4 shrink-0"
            :class="isChosen(option.value) ? 'text-primary' : 'opacity-0'"
          />
          <slot name="lead" :option="option" />
          <span v-if="option.color" class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: option.color }" />
          <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
          <span v-if="option.hint" class="shrink-0 text-xs text-muted-foreground">{{ option.hint }}</span>
        </button>
      </li>
      <li v-if="!shown.length" class="px-2 py-3 text-sm text-muted-foreground">Nothing matches.</li>
    </ul>
  </div>
</template>

<script>
/** Lists longer than this get a search field. */
const SEARCH_FROM = 8

/** The option list of a filter chip (popover or sheet). */
export default {
  name: 'TaskFilterOptions',
  props: {
    options: { type: Array, default: () => [] },
    value: { type: String, default: '' },
    multiple: { type: Boolean, default: false },
    searchable: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    error: { type: String, default: '' },
    testid: { type: String, required: true },
    /** Fills its container (a phone sheet sized to the screen) instead of capping its own height. */
    fill: { type: Boolean, default: false },
    /** Each option's test id is this plus its value (the task panel's pickers keep their own ids). */
    optionTestid: { type: String, default: '' },
  },
  emits: ['choose', 'retry'],
  data() {
    return { search: '' }
  },
  computed: {
    /** A short list needs no search field: everything is in view, and nothing invites the keyboard. */
    showSearch() {
      return this.searchable && (this.options.length > SEARCH_FROM || this.search !== '')
    },
    shown() {
      const term = this.search.trim().toLowerCase()
      if (!term) return this.options
      return this.options.filter((option) => option.label.toLowerCase().includes(term))
    },
  },
  methods: {
    isChosen(value) {
      if (!this.multiple) return this.value === value
      if (value === '' || value === 'none') return this.value === value
      return (this.value || '').split(',').includes(value)
    },
  },
}
</script>
