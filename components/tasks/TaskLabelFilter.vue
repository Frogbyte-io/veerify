<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        variant="outline"
        size="sm"
        :class="['h-9 gap-1.5 font-normal', { 'text-muted-foreground': !modelValue }]"
        :aria-label="`Labels: ${summary}`"
        data-testid="tasks-filter-labels"
      >
        <Icon name="lucide:tag" class="h-3.5 w-3.5" />
        <span class="max-w-[12rem] truncate">{{ summary }}</span>
        <Icon name="lucide:chevron-down" class="h-3.5 w-3.5 opacity-50" />
      </Button>
    </PopoverTrigger>
    <PopoverContent class="w-64 p-0" align="start" data-testid="tasks-filter-labels-popover">
      <Command>
        <CommandInput placeholder="Search labels…" data-testid="tasks-filter-labels-search" />
        <CommandList>
          <CommandEmpty>No matching labels.</CommandEmpty>
          <CommandGroup>
            <CommandItem value="none" data-testid="tasks-filter-labels-none" @select.prevent="toggleNone">
              <Checkbox :model-value="isNone" class="pointer-events-none" tabindex="-1" aria-hidden="true" />
              <span>No label</span>
            </CommandItem>
            <CommandItem
              v-for="label in labels"
              :key="label.id"
              :value="label.id"
              :data-testid="`tasks-filter-labels-option-${label.name}`"
              @select.prevent="toggle(label.id)"
            >
              <Checkbox
                :model-value="ids.includes(label.id)"
                class="pointer-events-none"
                tabindex="-1"
                aria-hidden="true"
              />
              <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: label.color }" />
              <span class="truncate">{{ label.name }}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
        <div v-if="modelValue" class="border-t p-1">
          <Button
            variant="ghost"
            size="sm"
            class="w-full justify-start"
            data-testid="tasks-filter-labels-clear"
            @click="$emit('update:modelValue', '')"
          >
            Any label
          </Button>
        </div>
      </Command>
    </PopoverContent>
  </Popover>
</template>

<script>
import { toast } from 'vue-sonner'
import { TASK_VIEW_LABELS_MAX, splitViewSet } from '~/lib/task-views'

/**
 * The board's label filter: `''` (any), `none` (tasks without labels) or label ids, any of them. The value is the
 * view state's: sorted, comma-separated ids (`lib/task-views.ts` canonicalises it).
 */
export default {
  name: 'TaskLabelFilter',
  props: {
    modelValue: { type: String, default: '' },
    labels: { type: Array, required: true },
  },
  emits: ['update:modelValue'],
  data() {
    return { open: false }
  },
  computed: {
    isNone() {
      return this.modelValue === 'none'
    },
    ids() {
      return this.isNone ? [] : splitViewSet(this.modelValue)
    },
    /** Selected ids that are still labels of the project (a deleted one must not hold a slot). */
    liveIds() {
      return this.ids.filter((id) => this.labels.some((label) => label.id === id))
    },
    summary() {
      if (!this.modelValue) return 'Any label'
      if (this.isNone) return 'No label'
      const names = this.ids.map((id) => this.labels.find((label) => label.id === id)?.name).filter(Boolean)
      if (!names.length) return 'Unknown label'
      return names.length === 1 ? names[0] : `${names.length} labels`
    },
  },
  methods: {
    emitIds(ids) {
      this.$emit('update:modelValue', [...ids].sort().join(','))
    },
    toggleNone() {
      this.$emit('update:modelValue', this.isNone ? '' : 'none')
    },
    toggle(id) {
      if (this.liveIds.includes(id)) this.emitIds(this.liveIds.filter((item) => item !== id))
      else if (this.liveIds.length < TASK_VIEW_LABELS_MAX) this.emitIds([...this.liveIds, id])
      else toast.error(`The filter holds up to ${TASK_VIEW_LABELS_MAX} labels`)
    },
  },
}
</script>
