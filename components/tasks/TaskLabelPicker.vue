<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <slot name="trigger" :open="open">
        <Button
          variant="outline"
          size="sm"
          :disabled="disabled"
          :data-testid="testid"
          :aria-label="triggerText"
          class="gap-1.5"
        >
          <Icon name="lucide:tag" class="h-3.5 w-3.5" />
          {{ triggerText }}
        </Button>
      </slot>
    </PopoverTrigger>
    <PopoverContent
      class="w-64 p-0"
      align="start"
      :data-testid="`${testid}-popover`"
      @open-auto-focus="keepKeyboardClosed"
    >
      <Command>
        <!-- Filtered here, not by the command list: it only knows items that existed before the search. -->
        <div class="flex h-9 items-center gap-2 border-b px-3">
          <Icon name="lucide:search" class="h-4 w-4 shrink-0 opacity-50" />
          <ListboxFilter
            v-model="search"
            :auto-focus="!touch"
            maxlength="50"
            placeholder="Search or create…"
            aria-label="Search or create a label"
            class="flex h-9 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
            :data-testid="`${testid}-search`"
          />
        </div>
        <CommandList>
          <p v-if="!visibleLabels.length && !createName" class="py-6 text-center text-sm text-muted-foreground">
            {{ labels.length ? 'No matching labels.' : 'No labels yet. Type a name to create one.' }}
          </p>
          <CommandGroup v-else>
            <CommandItem
              v-for="label in visibleLabels"
              :key="label.id"
              :value="label.id"
              :data-testid="`${testid}-option-${label.name}`"
              @select.prevent="toggle(label.id)"
            >
              <Checkbox
                :model-value="selected.includes(label.id)"
                class="pointer-events-none"
                tabindex="-1"
                aria-hidden="true"
              />
              <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: label.color }" />
              <span class="truncate">{{ label.name }}</span>
            </CommandItem>
            <CommandItem
              v-if="createName"
              value="__create__"
              :disabled="creating"
              :data-testid="`${testid}-create`"
              @select.prevent="create"
            >
              <Icon
                :name="creating ? 'lucide:loader-2' : 'lucide:plus'"
                :class="['h-4 w-4', { 'animate-spin': creating }]"
              />
              <span class="truncate">Create label "{{ createName }}"</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
        <p v-if="full" class="border-t px-3 py-2 text-xs text-muted-foreground">
          A task can have up to {{ max }} labels.
        </p>
      </Command>
    </PopoverContent>
  </Popover>
</template>

<script>
import { ListboxFilter } from 'reka-ui'
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { isTouchScreen, keepKeyboardClosed } from '~/lib/touch-focus'
import { LABELS_PER_TASK, labelNameKey, normalizeLabelName } from '~/lib/task-labels'

/**
 * Picks a task's labels from the project's: search, checkboxes, and `Create label "X"` for a name that is not there
 * yet (any project member may create one). Emits `change` with the full new set of ids and the delta
 * (`{ add }` / `{ remove }`), and `creating` while a new label is being made; the caller saves.
 */
export default {
  name: 'TaskLabelPicker',
  components: { ListboxFilter },
  props: {
    /** The project's labels ({ id, name, color }), by name. */
    labels: { type: Array, required: true },
    /** Ids currently on the task. */
    selected: { type: Array, required: true },
    /** `/api/tasks/projects/<id>` of the project, for creating labels. */
    api: { type: String, required: true },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: 'task-label-picker' },
  },
  emits: ['change', 'created', 'creating'],
  data() {
    // Touch screens: the search waits for a tap, so the keyboard does not cover the labels.
    return { open: false, search: '', creating: false, unmounted: false, max: LABELS_PER_TASK, touch: false }
  },
  computed: {
    full() {
      return this.selected.length >= LABELS_PER_TASK
    },
    triggerText() {
      return this.selected.length ? `Labels (${this.selected.length})` : 'Add labels'
    },
    visibleLabels() {
      const key = labelNameKey(this.search)
      return key ? this.labels.filter((label) => labelNameKey(label.name).includes(key)) : this.labels
    },
    /** The typed name when no label has it yet (ignoring case and spacing). */
    createName() {
      const name = normalizeLabelName(this.search)
      if (!name) return ''
      const key = labelNameKey(name)
      return this.labels.some((label) => labelNameKey(label.name) === key) ? '' : name
    },
  },
  watch: {
    open(value) {
      if (value) this.touch = isTouchScreen()
      else this.clearSearch()
    },
  },
  beforeUnmount() {
    this.unmounted = true
    // Whoever waits for a create must not wait forever for a picker that is gone.
    if (this.creating) this.$emit('creating', false)
  },
  methods: {
    keepKeyboardClosed,
    clearSearch() {
      this.search = ''
    },
    toggle(id) {
      if (this.disabled) return
      if (this.selected.includes(id)) {
        this.$emit(
          'change',
          this.selected.filter((item) => item !== id),
          { remove: [id] }
        )
        return
      }
      if (this.full) {
        toast.error(`A task can have up to ${LABELS_PER_TASK} labels`)
        return
      }
      this.$emit('change', [...this.selected, id], { add: [id] })
    },
    async create() {
      const name = this.createName
      if (!name || this.creating || this.disabled) return
      this.creating = true
      this.$emit('creating', true)
      try {
        const response = await $fetch(`${this.api}/labels`, { method: 'POST', body: { name } })
        const label = response.data
        // The picker is gone (dialog closed, destination changed): the label exists, nothing else changes.
        if (this.unmounted) return
        this.$emit('created', label)
        this.clearSearch()
        if (!this.full) this.$emit('change', [...this.selected, label.id], { add: [label.id] })
      } catch (err) {
        if (!this.unmounted) toast.error(apiErrorMessage(err, 'Could not create the label'))
      } finally {
        this.creating = false
        if (!this.unmounted) this.$emit('creating', false)
      }
    },
  },
}
</script>
