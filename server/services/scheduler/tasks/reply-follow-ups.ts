import { runHeldReplyFollowUps } from '~/server/utils/support-reply-hold'
import { defineScheduledTask } from '../registry'

export const REPLY_FOLLOW_UPS_TASK_NAME = 'support:reply-follow-ups'

/**
 * Every minute: follow-ups of replies released after their Undo hold (#38): their rules and "send and resolve". Its
 * own pass, so they never hold up the outbound mail queue; leased, so a crashed run's work is picked up again.
 */
export const replyFollowUpsTask = defineScheduledTask(REPLY_FOLLOW_UPS_TASK_NAME, '* * * * *', async () => ({
  ran: await runHeldReplyFollowUps(),
}))
