/**
 * The Android notification channels, shared by the server (which names the channel on each FCM message) and the web
 * app inside the shell (which creates them). The ids are stored on the phone: rename freely, but never change an id.
 * `general` is also the default channel in the app's manifest.
 */

import type { NotificationType } from '~/server/utils/notifications'

export type PushChannelId = 'inbox' | 'tasks' | 'feedback' | 'general'

export interface PushChannel {
  id: PushChannelId
  name: string
  description: string
  /** Android importance: 3 makes a sound, 4 also pops up on screen. */
  importance: 3 | 4
}

export const PUSH_CHANNELS: readonly PushChannel[] = [
  {
    id: 'inbox',
    name: 'Inbox',
    description: 'Conversations assigned to you, mentions, failed replies and SLA breaches',
    importance: 4,
  },
  { id: 'tasks', name: 'Tasks', description: 'Assignments, mentions, activity and reminders', importance: 4 },
  { id: 'feedback', name: 'Feedback', description: 'New feedback, comments and status changes', importance: 3 },
  { id: 'general', name: 'General', description: 'Everything else', importance: 3 },
]

const CHANNEL_BY_TYPE: Record<NotificationType, PushChannelId> = {
  status_change: 'feedback',
  new_comment: 'feedback',
  new_feedback: 'feedback',
  feedback_pinned: 'feedback',
  sla_breach: 'inbox',
  conversation_assigned: 'inbox',
  conversation_mention: 'inbox',
  reply_failed: 'inbox',
  member_joined: 'general',
  task_assigned: 'tasks',
  task_mention: 'tasks',
  task_activity: 'tasks',
  task_due: 'tasks',
  task_waiting_back: 'tasks',
  task_reminder: 'tasks',
  task_imported: 'tasks',
  task_sync_conflict: 'tasks',
  task_plan_proposed: 'tasks',
  order_update: 'general',
}

export function pushChannelFor(type: string | null | undefined): PushChannelId {
  return type && Object.hasOwn(CHANNEL_BY_TYPE, type) ? CHANNEL_BY_TYPE[type as NotificationType] : 'general'
}
