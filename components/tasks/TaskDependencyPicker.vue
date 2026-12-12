<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <!-- A small chip next to the linked tasks: just "+" on a row, "+ Dependency" when there are none. -->
      <button
        type="button"
        :class="[
          'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-dashed text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
          text ? 'px-2' : 'w-6 justify-center',
        ]"
        :disabled="disabled"
        :aria-label="label"
        :title="text ? undefined : label"
        :data-testid="testid"
      >
        <Icon name="lucide:plus" class="h-3.5 w-3.5 shrink-0" />{{ text }}
      </button>
    </PopoverTrigger>
    <PopoverContent
      class="w-80 p-0"
      align="start"
      data-testid="task-dependency-popover"
      @open-auto-focus="keepKeyboardClosed"
    >
      <Command>
        <!-- Which side the picked task goes on; starts on the row's side. -->
        <div class="flex items-center gap-1 border-b p-1.5" role="radiogroup" aria-label="Link as">
          <button
            v-for="option in sideOptions"
            :key="option.key"
            type="button"
            role="radio"
            :aria-checked="chosen === option.key ? 'true' : 'false'"
            :class="[
              'flex-1 rounded px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              chosen === option.key
                ? 'bg-muted font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            ]"
            :data-testid="`task-dependency-side-${option.key}`"
            @click="chosen = option.key"
          >
            {{ option.label }}
          </button>
        </div>
        <div class="flex h-9 items-center gap-2 border-b px-3">
          <Icon name="lucide:search" class="h-4 w-4 shrink-0 opacity-50" />
          <ListboxFilter
            v-model="search"
            :auto-focus="!touch"
            maxlength="100"
            placeholder="Search by key or title…"
            :aria-label="chosen === 'needs' ? 'Search what it needs' : 'Search what it unlocks'"
            class="flex h-9 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
            data-testid="task-dependency-search"
          />
        </div>
        <CommandList>
          <p v-if="loading && !results.length" class="py-6 text-center text-sm text-muted-foreground">Searching…</p>
          <p v-else-if="error" class="space-y-2 py-4 text-center text-sm">
            <span class="block text-destructive">{{ error }}</span>
            <Button size="sm" variant="outline" @click="find">Retry</Button>
          </p>
          <p v-else-if="!results.length" class="py-6 text-center text-sm text-muted-foreground">
            {{ search.trim().length < 2 ? 'Type at least two characters.' : 'No matching tasks.' }}
          </p>
          <CommandGroup v-else>
            <CommandItem
              v-for="task in results"
              :key="task.id"
              :value="task.id"
              :data-testid="`task-dependency-option-${task.key}`"
              @select.prevent="pick(task)"
            >
              <TaskStatusIcon :status="task.status" :size="14" class="shrink-0" />
              <span class="shrink-0 font-mono text-xs text-muted-foreground">{{ task.key }}</span>
              <span class="truncate">{{ task.title }}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
</template>

<script>
import { ListboxFilter } from 'reka-ui'
import { apiErrorMessage } from '~/lib/api-error'
import { isTouchScreen, keepKeyboardClosed } from '~/lib/touch-focus'

const SEARCH_DELAY_MS = 200

/**
 * Picks a task to link as a need or as a task it unlocks (Stage 12A): tasks of the task's own workspace by key or
 * title (`…/dependencies/candidates?q=`, whatever workspace is active), any status; a personal task only finds the
 * owner's other personal tasks. A switch at the top picks the side (It needs / It unlocks), starting on `side`. Leaves
 * out the task itself and the ones already linked on that side. Emits `pick` with `{ task, side }`.
 */
export default {
  name: 'TaskDependencyPicker',
  components: { ListboxFilter },
  props: {
    /** The trigger's accessible name (and its tooltip when it shows only "+"). */
    label: { type: String, required: true },
    /** Text next to the "+" (the "+ Dependency" chip of a task without links); none: just "+". */
    text: { type: String, default: '' },
    /** The side the picker starts on: `needs` (it needs the picked task first) or `unlocks`. */
    side: { type: String, default: 'needs' },
    /** The task's API base: `/api/tasks/projects/<space>/<taskId>`. */
    api: { type: String, required: true },
    /** The task being linked (left out of the results). */
    taskId: { type: String, required: true },
    /** Personal task: search the personal tasks only; otherwise every project (no personal tasks). */
    personal: { type: Boolean, default: false },
    /** Ids already linked, per side: `{ needs: [...], unlocks: [...] }`. */
    exclude: { type: Object, default: () => ({}) },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: 'task-dependency-add' },
  },
  emits: ['pick'],
  data() {
    return {
      open: false,
      chosen: this.side,
      search: '',
      found: [],
      loading: false,
      error: '',
      touch: false,
      request: 0,
      timer: null,
      sideOptions: [
        { key: 'needs', label: 'It needs' },
        { key: 'unlocks', label: 'It unlocks' },
      ],
    }
  },
  computed: {
    results() {
      const skip = new Set([this.taskId, ...(this.exclude[this.chosen] || [])])
      return this.found.filter((task) => !skip.has(task.id) && Boolean(task.projectId) !== this.personal)
    },
  },
  watch: {
    open(value) {
      if (value) {
        this.touch = isTouchScreen()
        this.chosen = this.side
      } else {
        this.search = ''
        this.found = []
        this.error = ''
      }
    },
    search() {
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => this.find(), SEARCH_DELAY_MS)
    },
  },
  beforeUnmount() {
    if (this.timer) clearTimeout(this.timer)
    this.request++
  },
  methods: {
    keepKeyboardClosed,
    async find() {
      const text = this.search.trim()
      const request = ++this.request
      if (text.length < 2) {
        this.found = []
        this.loading = false
        return
      }
      this.loading = true
      this.error = ''
      try {
        const response = await $fetch(`${this.api}/dependencies/candidates`, { query: { q: text } })
        if (request !== this.request) return
        this.found = response?.data?.tasks || []
      } catch (err) {
        if (request !== this.request) return
        this.error = apiErrorMessage(err, 'Could not search tasks')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    pick(task) {
      this.$emit('pick', { task, side: this.chosen })
      this.open = false
    },
  },
}
</script>
