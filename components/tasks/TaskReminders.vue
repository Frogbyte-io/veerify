<template>
  <div class="space-y-2" data-testid="task-reminders">
    <span class="text-xs text-muted-foreground">Remind me</span>
    <ul v-if="reminders.length" class="space-y-1">
      <li
        v-for="reminder in reminders"
        :key="reminder.id"
        class="flex items-center justify-between gap-2 text-xs"
        :data-testid="`task-reminder-${reminder.id}`"
      >
        <span class="inline-flex items-center gap-1">
          <Icon name="lucide:alarm-clock" class="h-3.5 w-3.5 text-muted-foreground" />
          {{ formatAt(reminder.remindAt) }}
        </span>
        <Button
          variant="ghost"
          size="icon"
          class="h-6 w-6"
          :disabled="busy"
          :aria-label="`Delete the reminder at ${formatAt(reminder.remindAt)}`"
          :data-testid="`task-reminder-delete-${reminder.id}`"
          @click="remove(reminder)"
        >
          <Icon name="lucide:x" class="h-3.5 w-3.5" />
        </Button>
      </li>
    </ul>
    <form class="flex items-center gap-2" @submit.prevent="add">
      <input
        v-model="at"
        type="datetime-local"
        :min="minAt"
        :class="inputClass"
        aria-label="Reminder time"
        data-testid="task-reminder-at"
      />
      <Button type="submit" size="sm" variant="outline" :disabled="!at || busy" data-testid="task-reminder-add">
        Add
      </Button>
    </form>
    <p class="text-xs text-muted-foreground">Only you get these, as a notification.</p>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

const INPUT_CLASS =
  'flex h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** `Date` as the value of a `datetime-local` input, in the browser's timezone. */
function localValue(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The viewer's own reminders on a task: add one at a local date and time, delete pending ones. */
export default {
  name: 'TaskReminders',
  props: { api: { type: String, required: true } },
  data() {
    return { reminders: [], at: '', busy: false, request: 0, inputClass: INPUT_CLASS, minAt: localValue(new Date()) }
  },
  watch: {
    api() {
      this.reminders = []
      this.at = ''
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/reminders`)
        if (request === this.request) this.reminders = response.data || []
      } catch {
        // Keep what is shown; the next change tries again.
      }
    },
    formatAt(value) {
      return new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    },
    async add() {
      const when = new Date(this.at)
      if (Number.isNaN(when.getTime())) return
      this.busy = true
      try {
        await $fetch(`${this.api}/reminders`, { method: 'POST', body: { remindAt: when.toISOString() } })
        this.at = ''
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the reminder'))
      } finally {
        this.busy = false
      }
    },
    async remove(reminder) {
      this.busy = true
      try {
        await $fetch(`${this.api}/reminders/${reminder.id}`, { method: 'DELETE' })
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the reminder'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
