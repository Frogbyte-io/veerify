<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <slot name="trigger" :open="open">
        <Button
          variant="outline"
          size="sm"
          :disabled="disabled"
          :data-testid="testid"
          aria-label="Labels"
          class="gap-1.5"
        >
          <Icon name="lucide:tag" class="h-3.5 w-3.5" />
          {{ triggerText }}
        </Button>
      </slot>
    </PopoverTrigger>
    <PopoverContent class="w-64 p-0" align="start" :data-testid="`${testid}-popover`">
      <!-- Re-mounted to clear the search after a create or when the picker closes. -->
      <Command :key="resetKey">
        <CommandInput
          placeholder="Search or create…"
          :data-testid="`${testid}-search`"
          maxlength="50"
          @input="search = $event.target.value"
        />
        <CommandList>
          <CommandEmpty v-if="!createName">No labels yet.</CommandEmpty>
          <CommandGroup>
            <CommandItem
              v-for="label in labels"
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
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { LABELS_PER_TASK, labelNameKey, normalizeLabelName } from '~/lib/task-labels'

/**
 * Picks a task's labels from the project's: search, checkboxes, and `Create label "X"` for a name that is not there
 * yet (any project member may create one). Emits the full new set of ids; the caller saves it.
 */
export default {
  name: 'TaskLabelPicker',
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
  emits: ['change', 'created'],
  data() {
    return { open: false, search: '', resetKey: 0, creating: false, max: LABELS_PER_TASK }
  },
  computed: {
    full() {
      return this.selected.length >= LABELS_PER_TASK
    },
    triggerText() {
      return this.selected.length ? `Labels (${this.selected.length})` : 'Add labels'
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
      if (!value) this.clearSearch()
    },
  },
  methods: {
    clearSearch() {
      this.search = ''
      this.resetKey++
    },
    toggle(id) {
      if (this.disabled) return
      if (this.selected.includes(id)) {
        this.$emit(
          'change',
          this.selected.filter((item) => item !== id)
        )
        return
      }
      if (this.full) {
        toast.error(`A task can have up to ${LABELS_PER_TASK} labels`)
        return
      }
      this.$emit('change', [...this.selected, id])
    },
    async create() {
      const name = this.createName
      if (!name || this.creating || this.disabled) return
      this.creating = true
      try {
        const response = await $fetch(`${this.api}/labels`, { method: 'POST', body: { name } })
        const label = response.data
        this.$emit('created', label)
        this.clearSearch()
        if (!this.full) this.$emit('change', [...this.selected, label.id])
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not create the label'))
      } finally {
        this.creating = false
      }
    },
  },
}
</script>
