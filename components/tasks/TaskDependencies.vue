<template>
  <!--
    Compact rows like Labels: "Needs" and "Unlocks", each a wrap of small chips plus "+". A side without links has no
    row; a task without any shows one "Dependencies" row with "+ Dependency" (the picker chooses the side).
    `grid`: the rows are <dt>/<dd> pairs inside the panel's field list (TaskDetailFields). `stacked`: label above the
    chips (the full task page's sidebar).
  -->
  <div :class="layout === 'grid' ? 'contents' : 'space-y-3'" data-testid="task-dependencies">
    <div
      v-for="(row, index) in rows"
      :key="row.key"
      :class="layout === 'grid' ? 'contents' : 'space-y-1'"
      :data-testid="row.key === 'none' ? 'task-dependencies-none' : `task-${row.key}`"
    >
      <component
        :is="layout === 'grid' ? 'dt' : 'span'"
        :class="
          layout === 'grid'
            ? ['flex items-center gap-2 self-start pt-1 text-muted-foreground', dimmedClass]
            : 'flex items-center gap-2 text-xs text-muted-foreground'
        "
      >
        <slot v-if="index === 0" name="switch" />{{ row.label }}
      </component>
      <component
        :is="layout === 'grid' ? 'dd' : 'div'"
        :class="['flex min-w-0 flex-wrap items-center gap-1', layout === 'grid' && 'py-0.5', dimmedClass]"
      >
        <span
          v-for="ref in row.refs"
          :key="ref.id"
          class="group/dep inline-flex h-6 min-w-0 max-w-[180px] items-center rounded-full border text-xs hover:bg-muted"
          :title="`${ref.key} ${ref.title}${ref.status === 'done' ? ' (done)' : ''}`"
          :data-testid="`task-${row.key}-${ref.key}`"
        >
          <button
            type="button"
            class="flex h-full min-w-0 flex-1 items-center gap-1 rounded-full px-1.5 text-left group-focus-within/dep:pr-0 group-hover/dep:pr-0 [@media(hover:none)]:pr-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="`Open ${ref.key} ${ref.title}`"
            @click="$emit('open', ref)"
          >
            <TaskStatusIcon :status="ref.status" :size="12" class="shrink-0" />
            <span class="shrink-0 font-mono text-[11px] text-muted-foreground">{{ ref.key }}</span>
            <!-- Struck through only when that task is done. -->
            <span class="truncate" :class="ref.status === 'done' ? 'text-muted-foreground line-through' : ''">{{
              ref.title
            }}</span>
          </button>
          <!-- × takes room only on hover or keyboard focus (always on touch screens, which have no hover). -->
          <button
            type="button"
            class="mx-0.5 hidden shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none group-focus-within/dep:inline-flex group-hover/dep:inline-flex [@media(hover:none)]:inline-flex"
            :aria-label="`Remove ${ref.key}`"
            :disabled="busy || disabled"
            :data-testid="`task-${row.key}-remove-${ref.key}`"
            @click="remove(row.key, ref)"
          >
            <Icon name="lucide:x" class="h-3 w-3" />
          </button>
        </span>
        <span
          v-if="row.key === 'needs' && task.needsHidden"
          class="inline-flex h-6 items-center rounded-full border border-dashed px-2 text-xs text-muted-foreground"
          :title="`Also needs ${task.needsHidden === 1 ? 'a task' : `${task.needsHidden} tasks`} in a project you can't open`"
          data-testid="task-dependencies-hidden"
          >+{{ task.needsHidden }} hidden</span
        >
        <TaskDependencyPicker
          :label="row.add"
          :text="row.key === 'none' ? 'Dependency' : ''"
          :side="row.key === 'unlocks' ? 'unlocks' : 'needs'"
          :api="api"
          :task-id="task.id"
          :personal="personal"
          :exclude="linkedIds"
          :disabled="busy || disabled"
          :testid="row.key === 'none' ? 'task-dependencies-add' : `task-${row.key}-add`"
          @pick="add($event.side, $event.task)"
        />
      </component>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/**
 * A task's dependencies (Stage 12A): what it needs done first and what it unlocks, as small chips (status, key, title)
 * that open the linked task on click, with add (search by key or title, either side) and remove. Writes
 * `…/dependencies` and emits `changed` with the task's new dependency fields (`needs`, `unlocks`, `needsHidden`,
 * `readiness`) for the host to merge into the task.
 */
export default {
  name: 'TaskDependencies',
  props: {
    task: { type: Object, required: true },
    /** The task's API base: `/api/tasks/projects/<space>/<taskId>`. */
    api: { type: String, required: true },
    personal: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    /** `grid`: <dt>/<dd> rows for the panel's field list; `stacked`: label above chips (the task page's sidebar). */
    layout: { type: String, default: 'grid' },
    /** Shown dimmed (switched off, while Choose fields… is open). */
    dimmed: { type: Boolean, default: false },
  },
  emits: ['changed', 'open'],
  data() {
    return { busy: false }
  },
  computed: {
    dimmedClass() {
      return this.dimmed ? 'opacity-50' : ''
    },
    linkedIds() {
      return {
        needs: (this.task.needs || []).map((ref) => ref.id),
        unlocks: (this.task.unlocks || []).map((ref) => ref.id),
      }
    },
    rows() {
      const needs = this.task.needs || []
      const unlocks = this.task.unlocks || []
      const rows = []
      if (needs.length || this.task.needsHidden) {
        rows.push({ key: 'needs', label: 'Needs', refs: needs, add: 'Add a dependency' })
      }
      if (unlocks.length) rows.push({ key: 'unlocks', label: 'Unlocks', refs: unlocks, add: 'Add a dependency' })
      if (!rows.length) rows.push({ key: 'none', label: 'Dependencies', refs: [], add: 'Add a dependency' })
      return rows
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
