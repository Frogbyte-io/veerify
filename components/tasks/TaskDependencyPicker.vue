<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="flex h-7 w-full items-center gap-1.5 rounded-md border border-dashed px-2 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
        :disabled="disabled"
        :data-testid="testid"
      >
        <Icon name="lucide:plus" class="h-3.5 w-3.5" />{{ label }}
      </button>
    </PopoverTrigger>
    <PopoverContent
      class="w-80 p-0"
      align="start"
      :data-testid="`${testid}-popover`"
      @open-auto-focus="keepKeyboardClosed"
    >
      <Command>
        <div class="flex h-9 items-center gap-2 border-b px-3">
          <Icon name="lucide:search" class="h-4 w-4 shrink-0 opacity-50" />
          <ListboxFilter
            v-model="search"
            :auto-focus="!touch"
            maxlength="100"
            placeholder="Search by key or title…"
            :aria-label="label"
            class="flex h-9 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
            :data-testid="`${testid}-search`"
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
              :data-testid="`${testid}-option-${task.key}`"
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
import { PERSONAL_SPACE } from '~/lib/tasks'

const SEARCH_DELAY_MS = 200

/**
 * Picks a task to link as a need or as a task it unlocks (Stage 12A): tasks of the active workspace by key or title
 * (`/api/tasks/list?q=`), any status; a personal task only finds the owner's other personal tasks. Leaves out the
 * task itself and the ones already linked. Emits `pick` with the task.
 */
export default {
  name: 'TaskDependencyPicker',
  components: { ListboxFilter },
  props: {
    label: { type: String, required: true },
    /** The task being linked (left out of the results). */
    taskId: { type: String, required: true },
    /** Personal task: search the personal tasks only; otherwise every project (no personal tasks). */
    personal: { type: Boolean, default: false },
    /** Ids already linked on this side. */
    exclude: { type: Array, default: () => [] },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: 'task-dependency-add' },
  },
  emits: ['pick'],
  data() {
    return { open: false, search: '', found: [], loading: false, error: '', touch: false, request: 0, timer: null }
  },
  computed: {
    results() {
      const skip = new Set([this.taskId, ...this.exclude])
      return this.found.filter((task) => !skip.has(task.id) && Boolean(task.projectId) !== this.personal)
    },
  },
  watch: {
    open(value) {
      if (value) this.touch = isTouchScreen()
      else {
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
        const response = await $fetch('/api/tasks/list', {
          query: {
            q: text,
            status: 'any',
            limit: 30,
            sort: 'updated',
            ...(this.personal ? { project: PERSONAL_SPACE } : {}),
          },
        })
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
      this.$emit('pick', task)
      this.open = false
    },
  },
}
</script>
