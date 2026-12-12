<template>
  <!-- A container: the two groups sit side by side only when the section itself is wide (full task page). -->
  <section class="@container space-y-2" data-testid="task-dependencies">
    <h3 class="flex items-center gap-2 text-sm font-semibold"><slot name="switch" />Dependencies</h3>
    <p v-if="task.needsHidden" class="text-xs text-muted-foreground" data-testid="task-dependencies-hidden">
      Also needs {{ task.needsHidden === 1 ? 'a task' : `${task.needsHidden} tasks` }} in a project you can't open.
    </p>
    <div class="grid grid-cols-1 gap-3 @xl:grid-cols-2">
      <div
        v-for="side in sides"
        :key="side.key"
        class="grid min-w-0 grid-cols-1 content-start gap-1"
        :data-testid="`task-${side.key}`"
      >
        <span class="text-xs font-medium text-muted-foreground">{{ side.label }}</span>
        <div
          v-for="ref in side.refs"
          :key="ref.id"
          class="group flex h-8 min-w-0 items-center gap-2 rounded-md border px-2 text-sm"
          :data-testid="`task-${side.key}-${ref.key}`"
        >
          <TaskStatusIcon :status="ref.status" :size="14" class="shrink-0" />
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline focus-visible:underline focus-visible:outline-none"
            :title="`Open ${ref.key}`"
            @click="$emit('open', ref)"
          >
            <span class="shrink-0 font-mono text-xs text-muted-foreground">{{ ref.key }}</span>
            <span class="truncate" :class="{ 'text-muted-foreground line-through': ref.status === 'done' }">{{
              ref.title
            }}</span>
          </button>
          <button
            type="button"
            class="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            :aria-label="`Remove ${ref.key}`"
            :disabled="busy || disabled"
            :data-testid="`task-${side.key}-remove-${ref.key}`"
            @click="remove(side.key, ref)"
          >
            <Icon name="lucide:x" class="h-3.5 w-3.5" />
          </button>
        </div>
        <p v-if="!side.refs.length" class="text-xs text-muted-foreground">{{ side.empty }}</p>
        <TaskDependencyPicker
          :label="side.add"
          :api="api"
          :task-id="task.id"
          :personal="personal"
          :exclude="side.refs.map((ref) => ref.id)"
          :disabled="busy || disabled"
          :testid="`task-${side.key}-add`"
          @pick="add(side.key, $event)"
        />
      </div>
    </div>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/**
 * A task's dependencies (Stage 12A): what it needs done first and what it unlocks, each linked task opening on click,
 * with add (search by key or title) and remove. Writes `…/dependencies` and emits `changed` with the task's new
 * dependency fields (`needs`, `unlocks`, `needsHidden`, `readiness`) for the host to merge into the task.
 */
export default {
  name: 'TaskDependencies',
  props: {
    task: { type: Object, required: true },
    /** The task's API base: `/api/tasks/projects/<space>/<taskId>`. */
    api: { type: String, required: true },
    personal: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['changed', 'open'],
  data() {
    return { busy: false }
  },
  computed: {
    sides() {
      return [
        {
          key: 'needs',
          label: 'Needs first',
          refs: this.task.needs || [],
          empty: 'Nothing. It can start now.',
          add: 'Add what it needs',
        },
        {
          key: 'unlocks',
          label: 'Unlocks',
          refs: this.task.unlocks || [],
          empty: 'Nothing waits for this.',
          add: 'Add what it unlocks',
        },
      ]
    },
  },
  methods: {
    async add(side, other) {
      await this.write(() => $fetch(`${this.api}/dependencies`, { method: 'POST', body: { [side]: other.id } }))
    },
    async remove(side, ref) {
      await this.write(() =>
        $fetch(`${this.api}/dependencies/${encodeURIComponent(ref.id)}`, {
          method: 'DELETE',
          query: { direction: side },
        })
      )
    },
    async write(run) {
      if (this.busy) return
      this.busy = true
      try {
        const response = await run()
        const { needs, unlocks, needsHidden, readiness } = response.data
        this.$emit('changed', { needs, unlocks, needsHidden, readiness })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the dependencies'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
