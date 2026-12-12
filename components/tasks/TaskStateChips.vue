<template>
  <span v-if="chips.length" class="inline-flex min-w-0 max-w-full items-center gap-1" data-testid="task-state-chips">
    <Badge
      v-for="chip in chips"
      :key="chip.kind"
      :variant="chip.kind === 'ready' ? 'info' : 'outline'"
      :class="chipClass(chip.kind)"
      :title="chip.title"
      :data-testid="`task-chip-${chip.kind}`"
    >
      <Icon v-if="chip.icon" :name="chip.icon" />
      <span class="min-w-0 truncate">{{ chip.text }}</span>
    </Badge>
  </span>
</template>

<script>
import { dependencyChip, waitingChipText } from '~/lib/task-dependencies'
import { formatDueDate } from '~/lib/task-due'
import { todayInZone } from '~/lib/task-timeline'

/**
 * The computed state of a task on rows and cards (Stage 12A): "Ready · unlocks 2", "Needs ACME-3 +1", or what a
 * Waiting task waits on and when it is back. Nothing for other tasks.
 */
export default {
  name: 'TaskStateChips',
  props: {
    task: { type: Object, required: true },
  },
  computed: {
    chips() {
      const chips = []
      if (this.task.status === 'waiting') {
        const today = todayInZone()
        const waiting = this.task.waiting || null
        chips.push({
          kind: 'waiting',
          icon: 'lucide:clock',
          text: waitingChipText(waiting, (date) => formatDueDate(date, today)),
          title: waiting?.reason ? `Waiting on: ${waiting.reason}` : 'Waiting',
        })
      }
      const dependency = dependencyChip({
        readiness: this.task.readiness ?? null,
        needs: this.task.needs || [],
        unlocks: this.task.unlocks || [],
        needsHidden: this.task.needsHidden || 0,
      })
      if (dependency) {
        const open = (this.task.needs || []).filter((ref) => ref.status !== 'done')
        chips.push({
          kind: dependency.kind,
          icon: dependency.kind === 'ready' ? 'lucide:lock-open' : '',
          text: dependency.text,
          title:
            dependency.kind === 'ready'
              ? 'Nothing it needs is still open'
              : `Needs first: ${open.map((ref) => `${ref.key} ${ref.title}`).join(', ') || 'a task you cannot open'}`,
        })
      }
      return chips
    },
  },
  methods: {
    chipClass(kind) {
      // As tall as the line it sits on. Badges never shrink by default; these do (and truncate their text), so a chip
      // never paints over its neighbours when the meta line is short of room. Start-aligned with a shrinking text span:
      // a centred badge clipped a long Waiting reason on both sides ("…firmed by the…").
      const base = 'h-4 min-w-0 shrink justify-start py-0 leading-4 [&>svg]:shrink-0'
      if (kind === 'blocked') return `${base} max-w-40 border-dashed font-normal text-muted-foreground`
      if (kind === 'waiting') return `${base} max-w-52 border-transparent bg-task-waiting-soft text-task-waiting`
      return `${base} max-w-40`
    },
  },
}
</script>
