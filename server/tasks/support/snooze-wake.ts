import { snoozeWakeTask } from '~/server/services/scheduler/tasks/snooze-wake'

export default defineTask({
  meta: {
    name: 'support:snooze-wake',
    description: 'Reopen snoozed inbox conversations whose snooze time has come.',
  },
  async run() {
    const result = await snoozeWakeTask.handler()
    return { result }
  },
})
