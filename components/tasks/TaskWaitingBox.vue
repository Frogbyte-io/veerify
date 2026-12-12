<template>
  <div
    class="space-y-1 rounded-md border border-task-waiting/30 bg-task-waiting-soft px-3 py-2 text-sm"
    data-testid="task-waiting-box"
  >
    <p class="flex items-center gap-1.5 font-medium text-task-waiting">
      <Icon name="lucide:clock" class="h-4 w-4" />{{ since ? `Waiting since ${since}` : 'Waiting' }}
    </p>
    <p v-if="task.waiting?.reason" class="break-words" data-testid="task-waiting-reason-text">
      {{ task.waiting.reason }}
    </p>
    <p class="text-xs text-muted-foreground">
      {{
        until
          ? `Comes back to To do on ${until}. Its assignees get a nudge then.`
          : 'No date: it waits until someone moves it.'
      }}
    </p>
    <div class="flex gap-1.5 pt-1">
      <Button
        size="sm"
        variant="outline"
        class="h-7 px-2 text-xs"
        :disabled="disabled"
        data-testid="task-waiting-arrived"
        @click="$emit('save', { status: 'todo' })"
      >
        It arrived
      </Button>
      <Button
        size="sm"
        variant="ghost"
        class="h-7 px-2 text-xs"
        :disabled="disabled"
        data-testid="task-waiting-change"
        @click="dialog = true"
      >
        Change
      </Button>
    </div>
    <TaskWaitingDialog
      v-model:open="dialog"
      editing
      :initial-reason="task.waiting?.reason || ''"
      :initial-until="task.waiting?.until || ''"
      @confirm="$emit('save', $event)"
    />
  </div>
</template>

<script>
import { formatCalendarDate } from '~/lib/task-activity'

/**
 * What a Waiting task waits on (Stage 12A): since when, the reason and the date it comes back, with "It arrived" (back
 * to To do now) and Change (reason and date). Emits `save` with a PATCH body.
 */
export default {
  name: 'TaskWaitingBox',
  props: {
    task: { type: Object, required: true },
    disabled: { type: Boolean, default: false },
  },
  emits: ['save'],
  data() {
    return { dialog: false }
  },
  computed: {
    since() {
      const since = this.task.waiting?.since
      if (!since) return ''
      // The viewer's own calendar day.
      const at = new Date(since)
      const pad = (n) => String(n).padStart(2, '0')
      return formatCalendarDate(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`)
    },
    until() {
      return formatCalendarDate(this.task.waiting?.until)
    },
  },
}
</script>
