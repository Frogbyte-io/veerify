<template>
  <section class="space-y-1.5" data-testid="task-checklist">
    <h3 class="flex items-center gap-2 text-sm font-semibold">
      Checklist
      <span
        v-if="items.length"
        class="ml-auto flex items-center gap-2 text-xs font-normal text-muted-foreground"
        data-testid="task-checklist-progress"
      >
        <span class="font-mono">{{ summary.done }}/{{ summary.total }}</span>
        <span class="h-1 w-16 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <span class="block h-full rounded-full bg-success" :style="{ width: `${progress}%` }" />
        </span>
      </span>
    </h3>

    <div v-if="loading && !items.length" class="space-y-1.5" data-testid="task-checklist-loading">
      <Skeleton class="h-5 w-2/3" />
      <Skeleton class="h-5 w-1/2" />
    </div>
    <p v-else-if="error && !items.length" class="text-sm text-destructive">
      {{ error }} <button type="button" class="underline" @click="load()">Retry</button>
    </p>

    <VueDraggable
      v-if="items.length"
      v-model="items"
      tag="ul"
      handle="[data-checklist-grip]"
      :animation="150"
      :disabled="busy"
      ghost-class="opacity-40"
      class="-mx-1"
      @end="onDragEnd"
    >
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="group flex items-start gap-1.5 rounded-md px-1 py-0.5 hover:bg-muted focus-within:bg-muted"
        :data-testid="`task-checklist-item-${index}`"
        :data-item-id="item.id"
        @keydown.alt.up.prevent="moveBy(item, -1)"
        @keydown.alt.down.prevent="moveBy(item, 1)"
      >
        <button
          type="button"
          data-checklist-grip
          class="mt-0.5 flex h-5 w-4 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
          :aria-label="`Reorder ${item.text} (Alt+↑ / Alt+↓)`"
          tabindex="-1"
        >
          <Icon name="lucide:grip-vertical" class="h-3.5 w-3.5" />
        </button>
        <Checkbox
          class="mt-[3px]"
          :model-value="item.done"
          :aria-label="item.text"
          :data-testid="`task-checklist-check-${index}`"
          @update:model-value="toggle(item, $event === true)"
        />
        <Input
          v-if="editingId === item.id"
          ref="editInput"
          v-model="editText"
          class="h-6 min-w-0 flex-1 px-1.5 text-sm"
          :maxlength="maxText"
          aria-label="Edit checklist item"
          data-testid="task-checklist-edit-input"
          @keydown.enter.prevent="saveEdit(item)"
          @keydown.esc.prevent.stop="cancelEdit"
          @blur="saveEdit(item)"
        />
        <button
          v-else
          type="button"
          class="min-w-0 flex-1 cursor-text break-words text-left text-sm leading-6"
          :class="{ 'text-muted-foreground line-through decoration-border': item.done }"
          :title="'Edit'"
          :data-testid="`task-checklist-text-${index}`"
          @click="startEdit(item)"
        >
          {{ item.text }}
        </button>
        <button
          type="button"
          class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-destructive sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
          :aria-label="`Delete ${item.text}`"
          :data-testid="`task-checklist-delete-${index}`"
          @click="remove(item)"
        >
          <Icon name="lucide:x" class="h-3.5 w-3.5" />
        </button>
      </li>
    </VueDraggable>

    <form v-if="!loading || items.length || error" class="flex items-center gap-2" @submit.prevent="add">
      <Input
        v-model="newText"
        class="h-8 min-w-0 flex-1 border-dashed text-sm"
        :maxlength="maxText"
        :placeholder="full ? 'The checklist is full' : 'Add an item'"
        :disabled="full"
        aria-label="Add checklist item"
        data-testid="task-checklist-add"
        @paste="onPaste"
      />
    </form>
    <p v-if="githubLinked" class="text-xs text-muted-foreground" data-testid="task-checklist-github-note">
      Only in Veerify: the checklist is not synced to GitHub.
    </p>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { VueDraggable } from 'vue-draggable-plus'
import { apiErrorMessage } from '~/lib/api-error'
import { withSaveDeadline } from '~/lib/task-save-queue'
import {
  checklistLinesFromPaste,
  normalizeChecklistText,
  summarizeChecklist,
  TASK_CHECKLIST_MAX,
  TASK_CHECKLIST_TEXT_MAX,
} from '~/lib/task-checklist'

/**
 * Checklist writes waiting or running, per task API path (module-wide, so the panel and the full view, or a reopened
 * panel, share them). Writes of one task run one after another; another task's writes never wait for them.
 */
const checklistQueues = new Map()

/** Resolves when the task's writes queued so far have settled. */
function checklistWritesSettled(api) {
  return checklistQueues.get(api) ?? Promise.resolve()
}

/**
 * A task's checklist (Stage 12B): tick, click the text to edit, × to delete, drag the grip or Alt+↑ / Alt+↓ to
 * reorder, and "Add an item" at the bottom (pasting several lines adds one item per line). `api` is the task's API
 * path. Emits `changed({ done, total })` after every change it made, so the list can update the row's chip.
 */
export default {
  name: 'TaskChecklist',
  components: { VueDraggable },
  props: {
    api: { type: String, required: true },
    /** The task has a GitHub issue: say that the checklist stays here. */
    githubLinked: { type: Boolean, default: false },
    /**
     * The task's `checklist` summary as last read. When a fresh read of the task (someone else ticked an item) no
     * longer matches what is shown, the checklist is read again.
     */
    remoteSummary: { type: Object, default: null },
  },
  emits: ['changed'],
  data() {
    return {
      items: [],
      loading: true,
      error: null,
      request: 0,
      newText: '',
      /** Task API paths whose write failed: read that checklist again once its queue is empty. */
      staleApis: {},
      editingId: null,
      editText: '',
      /** Writes not finished yet, per task API path (a task switched away from keeps its own). */
      pendingByApi: {},
      maxText: TASK_CHECKLIST_TEXT_MAX,
    }
  },
  computed: {
    /** Writes of the task shown that are still on their way. */
    pending() {
      return this.pendingByApi[this.api] || 0
    },
    summary() {
      return summarizeChecklist(this.items)
    },
    progress() {
      return this.summary.total ? Math.round((100 * this.summary.done) / this.summary.total) : 0
    },
    full() {
      return this.items.length >= TASK_CHECKLIST_MAX
    },
    /** No dragging while an item is being edited. */
    busy() {
      return this.editingId !== null
    },
  },
  watch: {
    remoteSummary(next) {
      if (!next || this.loading || this.pending || this.editingId !== null) return
      if (next.done !== this.summary.done || next.total !== this.summary.total) this.load()
    },
    api() {
      this.items = []
      this.error = null
      this.loading = true
      this.editingId = null
      this.newText = ''
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      const api = this.api
      try {
        // Writes of this task still on their way (made here before switching away, or in another view) land first.
        await checklistWritesSettled(api)
        if (request !== this.request) return
        const response = await $fetch(`${api}/checklist`)
        if (request !== this.request) return
        this.items = response.data || []
        this.error = null
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load the checklist')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    changed() {
      this.$emit('changed', { ...this.summary })
    },
    /**
     * Runs a write after the earlier ones of the same task (so quick ticks, moves and renames reach the server in the
     * order they were made); on failure says so and reads the checklist again, which undoes the optimistic change.
     */
    write(run, failure) {
      const api = this.api
      this.pendingByApi[api] = (this.pendingByApi[api] || 0) + 1
      const step = async () => {
        try {
          // A request that never answers must not hold up every later change.
          // The signal cancels a request that ran out of time, so it cannot land after the writes behind it.
          await withSaveDeadline((signal) => run(api, signal))
          if (api === this.api) this.changed()
          return true
        } catch (err) {
          toast.error(apiErrorMessage(err, failure))
          this.staleApis = { ...this.staleApis, [api]: true }
          return false
        } finally {
          const left = this.pendingByApi[api] - 1
          if (left) this.pendingByApi[api] = left
          else this.pendingByApi = Object.fromEntries(Object.entries(this.pendingByApi).filter(([key]) => key !== api))
          // Read again once the queue is empty, so writes still waiting keep their optimistic changes until then.
          if (!left && this.staleApis[api]) {
            this.staleApis = Object.fromEntries(Object.entries(this.staleApis).filter(([key]) => key !== api))
            if (api === this.api) this.load()
          }
        }
      }
      const result = checklistWritesSettled(api).then(step)
      const tail = result.then(() => undefined)
      checklistQueues.set(api, tail)
      // Forget an empty queue, so a long visit does not keep one per task it showed.
      tail.then(() => {
        if (checklistQueues.get(api) === tail) checklistQueues.delete(api)
      })
      return result
    },
    async toggle(item, done) {
      if (item.done === done) return
      item.done = done
      await this.write(
        (api, signal) => $fetch(`${api}/checklist/${item.id}`, { method: 'PATCH', body: { done }, signal }),
        'Could not update the item'
      )
    },
    startEdit(item) {
      this.editingId = item.id
      this.editText = item.text
      this.$nextTick(() => {
        const input = Array.isArray(this.$refs.editInput) ? this.$refs.editInput[0] : this.$refs.editInput
        const el = input?.$el || input
        el?.focus?.()
        el?.select?.()
      })
    },
    cancelEdit() {
      this.editingId = null
      this.editText = ''
    },
    async saveEdit(item) {
      if (this.editingId !== item.id) return
      const text = normalizeChecklistText(this.editText)
      this.cancelEdit()
      // Emptying the text keeps the old one: deleting is the × button.
      if (!text || text === item.text) return
      const previous = item.text
      item.text = text
      const saved = await this.write(
        (api, signal) => $fetch(`${api}/checklist/${item.id}`, { method: 'PATCH', body: { text }, signal }),
        'Could not rename the item'
      )
      if (!saved && item.text === text) item.text = previous
    },
    async remove(item) {
      this.items = this.items.filter((other) => other.id !== item.id)
      await this.write(
        (api, signal) => $fetch(`${api}/checklist/${item.id}`, { method: 'DELETE', signal }),
        'Could not delete the item'
      )
    },
    /** Adds items at the end, in order: one request (and one activity entry) for a pasted list. */
    async addTexts(entries) {
      if (this.items.length + entries.length > TASK_CHECKLIST_MAX) {
        toast.error(`A checklist holds at most ${TASK_CHECKLIST_MAX} items`)
        return
      }
      await this.write(async (api, signal) => {
        const one = entries.length === 1
        const response = await $fetch(`${api}/checklist`, {
          method: 'POST',
          signal,
          body: one ? { text: entries[0].text, ...(entries[0].done ? { done: true } : {}) } : { items: entries },
        })
        if (api === this.api) this.items = [...this.items, ...(one ? [response.data] : response.data)]
      }, 'Could not add the item')
    },
    add() {
      const text = normalizeChecklistText(this.newText)
      if (!text) return
      this.newText = ''
      this.addTexts([{ text }])
    },
    /** Several pasted lines become several items. */
    onPaste(event) {
      const pasted = event.clipboardData?.getData('text') || ''
      if (!/\r?\n/.test(pasted.trim())) return
      const entries = checklistLinesFromPaste(pasted)
      if (entries.length < 2) return
      event.preventDefault()
      this.addTexts(entries)
    },
    async moveTo(item, afterItemId) {
      await this.write(
        (api, signal) => $fetch(`${api}/checklist/${item.id}/move`, { method: 'POST', body: { afterItemId }, signal }),
        'Could not move the item'
      )
    },
    onDragEnd(event) {
      if (event.oldIndex === event.newIndex) return
      const item = this.items[event.newIndex]
      if (!item) return
      this.moveTo(item, this.items[event.newIndex - 1]?.id ?? null)
    },
    /** Alt+↑ / Alt+↓ on a focused item. */
    async moveBy(item, step) {
      if (this.busy) return
      const from = this.items.findIndex((other) => other.id === item.id)
      const to = from + step
      if (from < 0 || to < 0 || to >= this.items.length) return
      const list = [...this.items]
      list.splice(from, 1)
      list.splice(to, 0, item)
      this.items = list
      await this.moveTo(item, list[to - 1]?.id ?? null)
      this.$nextTick(() => {
        this.$el.querySelector(`[data-item-id="${item.id}"] [role="checkbox"]`)?.focus()
      })
    },
  },
}
</script>
