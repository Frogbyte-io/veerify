import type { NotificationType } from './notifications'

/**
 * Which user preference key gates each notification type.
 *
 * A type absent from this map is ungated and always delivered (subject to the
 * global `inAppNotifications` switch) - `feedback_pinned` has no toggle of its
 * own today. Keys must stay in step with `DEFAULT_PREFERENCES` in
 * `server/api/notifications/preferences.get.ts` and the zod whitelist in
 * `preferences.put.ts`, or a toggle silently does nothing.
 *
 * `marketingDigest` is not a notification type: it gates the daily Marketing
 * mentions digest email (`server/services/marketing/mentions/digest.ts`).
 */
export const PREFERENCE_KEY_BY_TYPE: Partial<Record<NotificationType, string>> = {
  new_feedback: 'newFeedback',
  status_change: 'statusChanges',
  new_comment: 'newComments',
  conversation_assigned: 'conversationAssigned',
  conversation_mention: 'conversationMentions',
  task_assigned: 'taskAssigned',
  task_mention: 'taskMentions',
  task_activity: 'taskFollowing',
  task_due: 'taskDueReminders',
  // A Waiting task back on its date is a reminder too (Stage 12A).
  task_waiting_back: 'taskDueReminders',
  // "GitHub sync": issues imported for the user and tasks whose GitHub issue was changed differently.
  task_imported: 'githubSync',
  task_sync_conflict: 'githubSync',
  // Plan suggestions proposed in a project the user administers (Stage 12I).
  task_plan_proposed: 'taskPlanSuggestions',
  // A parcel is ready to pick up, delivered or in trouble (#302).
  order_update: 'orderUpdates',
}
