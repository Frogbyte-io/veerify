import { runSnoozeWake } from '~/server/utils/support-snooze'
import { defineScheduledTask } from '../registry'

export const SNOOZE_WAKE_TASK_NAME = 'support:snooze-wake'

/** Every minute: snoozed Inbox conversations whose time has come are open again (#39). */
export const snoozeWakeTask = defineScheduledTask(SNOOZE_WAKE_TASK_NAME, '* * * * *', () => runSnoozeWake())
