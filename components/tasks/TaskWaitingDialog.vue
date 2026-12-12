<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="sm:max-w-[440px]" data-testid="task-waiting-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>
          It leaves the working list and comes back to To do by itself on the date. Its assignees get a nudge then.
        </DialogDescription>
      </DialogHeader>
      <form class="space-y-4" @submit.prevent="confirm">
        <div class="space-y-1.5">
          <Label for="task-waiting-reason">Waiting on</Label>
          <Input
            id="task-waiting-reason"
            ref="reason"
            v-model="reason"
            :maxlength="reasonMax"
            placeholder="A part, a reply, a lab slot…"
            data-testid="task-waiting-reason"
          />
        </div>
        <div class="space-y-1.5">
          <Label for="task-waiting-until">Back on</Label>
          <Input
            id="task-waiting-until"
            v-model="until"
            type="date"
            :min="today"
            class="w-44"
            data-testid="task-waiting-until"
          />
          <div class="flex flex-wrap gap-1.5">
            <Button
              v-for="pick in picks"
              :key="pick.days"
              type="button"
              size="sm"
              variant="outline"
              class="h-7 px-2 text-xs"
              :data-testid="`task-waiting-pick-${pick.days}`"
              @click="until = addDays(today, pick.days)"
            >
              {{ pick.label }}
            </Button>
            <Button
              v-if="until"
              type="button"
              size="sm"
              variant="ghost"
              class="h-7 px-2 text-xs"
              data-testid="task-waiting-no-date"
              @click="until = ''"
            >
              No date
            </Button>
          </div>
          <p v-if="!until" class="text-xs text-muted-foreground">Without a date it waits until someone moves it.</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" @click="$emit('update:open', false)">Cancel</Button>
          <Button type="submit" data-testid="task-waiting-save">{{ saveLabel }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script>
import { WAITING_QUICK_PICKS } from '~/lib/task-dependencies'
import { addDays, todayInZone } from '~/lib/task-timeline'
import { TASK_WAITING_REASON_MAX } from '~/lib/tasks'

/**
 * Asks why a task waits and when it comes back (Stage 12A). Emits `confirm` with `{ waitingReason, waitingUntil }`
 * (null for an empty one); the host writes them with `status: 'waiting'`.
 */
export default {
  name: 'TaskWaitingDialog',
  props: {
    open: { type: Boolean, default: false },
    /** How many tasks wait (bulk); 1 shows the task's own wording. */
    count: { type: Number, default: 1 },
    /** The current values when changing a Waiting task's reason or date. */
    initialReason: { type: String, default: '' },
    initialUntil: { type: String, default: '' },
    /** Changing a task that already waits. */
    editing: { type: Boolean, default: false },
  },
  emits: ['update:open', 'confirm'],
  data() {
    return {
      reason: '',
      until: '',
      today: todayInZone(),
      picks: WAITING_QUICK_PICKS,
      reasonMax: TASK_WAITING_REASON_MAX,
    }
  },
  computed: {
    title() {
      if (this.editing) return 'Change what it waits on'
      return this.count > 1 ? `Set ${this.count} tasks to Waiting` : 'Set to Waiting'
    },
    saveLabel() {
      return this.editing ? 'Save' : 'Set to Waiting'
    },
  },
  watch: {
    open: {
      immediate: true,
      handler(open) {
        if (!open) return
        this.today = todayInZone()
        this.reason = this.initialReason
        this.until = this.initialUntil || (this.editing ? '' : addDays(this.today, 7))
      },
    },
  },
  methods: {
    addDays,
    confirm() {
      this.$emit('confirm', { waitingReason: this.reason.trim() || null, waitingUntil: this.until || null })
      this.$emit('update:open', false)
    },
  },
}
</script>
