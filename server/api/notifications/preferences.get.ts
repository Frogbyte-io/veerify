/**
 * @openapi
 * /api/notifications/preferences:
 *   get:
 *     tags: [Notifications]
 *     summary: Get notification preferences
 *     description: >
 *       Returns the caller's notification preference flags; unset flags default to true. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: getNotificationPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     responses:
 *       200: { description: "Preference flags: emailNotifications, inAppNotifications, pushNotifications, newFeedback, statusChanges, newComments, conversationAssigned, conversationMentions, taskAssigned, taskMentions, taskFollowing, taskDueReminders, githubSync, taskPlanSuggestions, orderUpdates, marketingDigest (booleans); taskReminderHour (0-23); taskReminderTimeZone (IANA name or null); per-row delivery channels as <preference>Push and <preference>Email booleans (e.g. taskAssignedEmail; Email is offered on taskAssigned and taskDueReminders only)" }
 *       401: { description: "Not authenticated" }
 */
import { eq } from 'drizzle-orm'
import { createSuccessResponse } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { channelPreferenceDefaults } from '~/lib/notification-channels'

const DEFAULT_PREFERENCES = {
  emailNotifications: true,
  inAppNotifications: true,
  // Mirror in-app notifications to devices subscribed to Web Push (server/services/push.ts)
  pushNotifications: true,
  newFeedback: true,
  statusChanges: true,
  newComments: true,
  // Support notifications default on: being handed a ticket, or named in a
  // note, is directed at one specific person and is the kind of thing they
  // are expected to act on.
  conversationAssigned: true,
  conversationMentions: true,
  // Being assigned a task is directed at one person, like a ticket assignment.
  taskAssigned: true,
  // Being mentioned in a task description or comment.
  taskMentions: true,
  // Status changes, comments and assignee changes on tasks the user follows.
  taskFollowing: true,
  // A reminder on the due date of tasks assigned to the user, unassigned tasks they follow and their personal tasks.
  taskDueReminders: true,
  // GitHub issues imported as tasks for the user, and sync conflicts on their tasks (Stage 07).
  githubSync: true,
  // Plan changes an agent or a teammate proposed in a project the user administers (Stage 12I).
  taskPlanSuggestions: true,
  // Parcels of things the user asked for or ordered (#302).
  orderUpdates: true,
  // The local hour (0-23) due-date reminders are sent at, in `taskReminderTimeZone` (UTC until a browser sets it).
  taskReminderHour: 9,
  taskReminderTimeZone: null as string | null,
  // Daily Marketing mentions digest email (team admins only receive it)
  marketingDigest: true,
  // Where each row is also sent ("Send to" in Settings → Notifications), e.g. taskAssignedEmail: lib/notification-channels.ts
  ...channelPreferenceDefaults(),
}

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)

  const [dbUser] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, session.user.id)).limit(1)

  const prefs = {
    ...DEFAULT_PREFERENCES,
    ...(dbUser?.settings?.notificationPreferences || {}),
  }

  return createSuccessResponse(prefs)
})
