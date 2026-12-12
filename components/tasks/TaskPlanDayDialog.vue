<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="flex max-h-[85dvh] flex-col gap-0 p-0 sm:max-w-[520px]" data-testid="task-plan-day">
      <DialogHeader class="border-b px-5 py-4 text-left">
        <DialogTitle>Plan my day</DialogTitle>
        <DialogDescription>Pick what you'll get done today.</DialogDescription>
      </DialogHeader>
      <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <p v-if="!sections.length" class="px-2 py-6 text-center text-sm text-muted-foreground">
          Nothing to pick from yet. Add a task or take one from Suggested.
        </p>
        <section v-for="section in sections" :key="section.id" :data-testid="`task-plan-day-${section.id}`">
          <h3 class="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {{ section.label }}
          </h3>
          <button
            v-for="item in section.items"
            :key="item.task.id"
            type="button"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
            :class="selected.includes(item.task.id) ? 'bg-primary-soft' : ''"
            :aria-pressed="selected.includes(item.task.id)"
            :data-testid="`task-plan-day-pick-${item.task.key}`"
            @click="toggle(item.task.id)"
          >
            <span
              class="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
              :class="selected.includes(item.task.id) ? 'border-primary bg-primary text-primary-foreground' : ''"
              aria-hidden="true"
            >
              <Icon v-if="selected.includes(item.task.id)" name="lucide:check" class="h-3 w-3" />
            </span>
            <span class="shrink-0 font-mono text-xs text-muted-foreground">{{ item.task.key }}</span>
            <span class="min-w-0 flex-1 truncate">{{ item.task.title }}</span>
            <span class="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{{ item.why }}</span>
          </button>
        </section>
      </div>
      <DialogFooter class="flex-row items-center gap-2 border-t px-5 py-3 sm:justify-between">
        <span class="text-xs text-muted-foreground" data-testid="task-plan-day-count">{{ countText }}</span>
        <!-- Nothing ticked clears a day that had picks. -->
        <Button
          :disabled="saving || (!selected.length && !preselected.length)"
          data-testid="task-plan-day-set"
          @click="$emit('set', selected)"
        >
          {{ selected.length || !preselected.length ? 'Set today' : 'Clear today' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
/** Picks more than this get a gentle note: a day rarely holds more. */
const COMFORTABLE = 3

/**
 * Plan my day (Stage 12E): candidates in sections (`planDaySections`), ticked rows, Set today. Opens with
 * `preselected` (today's picks, else the first three candidates).
 */
export default {
  name: 'TaskPlanDayDialog',
  props: {
    open: { type: Boolean, default: false },
    sections: { type: Array, default: () => [] },
    preselected: { type: Array, default: () => [] },
    saving: { type: Boolean, default: false },
  },
  emits: ['update:open', 'set'],
  data() {
    return { selected: [] }
  },
  computed: {
    countText() {
      const n = this.selected.length
      if (!n) return '0 picked · 2–3 is a good day'
      if (n > COMFORTABLE) return `${n} picked · more than ${COMFORTABLE} rarely fits in a day`
      return `${n} picked`
    },
  },
  watch: {
    open: {
      immediate: true,
      handler(open) {
        if (open) this.selected = [...this.preselected]
      },
    },
  },
  methods: {
    toggle(id) {
      this.selected = this.selected.includes(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id]
    },
  },
}
</script>
