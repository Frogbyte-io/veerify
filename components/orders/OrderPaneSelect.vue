<template>
  <div class="grid min-h-9 grid-cols-[7rem_1fr] items-center gap-2">
    <span class="text-muted-foreground">{{ label }}</span>
    <div class="flex min-w-0 items-center gap-2">
      <Select :model-value="value || NONE" @update:model-value="pick">
        <SelectTrigger class="h-7 min-w-0 flex-1 text-[13px]" :data-testid="testId" :aria-label="label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="NONE">{{ empty }}</SelectItem>
          <SelectItem v-for="option in options" :key="option.id" :value="option.id">{{ option.label }}</SelectItem>
        </SelectContent>
      </Select>
      <span v-if="value && value === defaultId" class="shrink-0 text-xs text-muted-foreground">default</span>
    </div>
  </div>
</template>

<script>
const NONE = '__none__'

/** A labelled pick list in the order pane; emits the id, or null for none. */
export default {
  name: 'OrderPaneSelect',
  props: {
    label: { type: String, required: true },
    value: { type: String, default: null },
    options: { type: Array, default: () => [] },
    defaultId: { type: String, default: null },
    empty: { type: String, default: 'None' },
    testId: { type: String, default: undefined },
  },
  emits: ['change'],
  data() {
    return { NONE }
  },
  methods: {
    pick(next) {
      const id = next === NONE ? null : next
      if (id !== (this.value || null)) this.$emit('change', id)
    },
  },
}
</script>
