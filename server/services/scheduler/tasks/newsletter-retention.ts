import { purgeUnconfirmedSubscriptions } from '~/server/services/newsletter/privacy'
import { defineScheduledTask } from '../registry'

/** Deletes newsletter signups left unconfirmed for 30 days (design D15), and subscribers left with no list. */
export const NEWSLETTER_RETENTION_TASK_NAME = 'newsletter:retention'

export const newsletterRetentionTask = defineScheduledTask(NEWSLETTER_RETENTION_TASK_NAME, '40 3 * * *', async () =>
  purgeUnconfirmedSubscriptions()
)
