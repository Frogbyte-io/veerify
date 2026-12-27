/**
 * @openapi
 * /api/notifications/preferences:
 *   put:
 *     tags: [Notifications]
 *     summary: Update notification preferences
 *     description: >
 *       Merges the given flags into the caller's stored preferences; omitted flags keep their value and unknown keys are dropped. Requires authentication: a session cookie or a personal API key (`Authorization: Bearer vfy_usr_...`).
 *     operationId: updateNotificationPreferences
 *     security:
 *       - cookieAuth: []
 *       - userApiKeyAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               emailNotifications: { type: boolean, description: "Master switch for notification emails" }
 *               inAppNotifications: { type: boolean }
 *               pushNotifications: { type: boolean, description: "Send in-app notifications to subscribed devices as push notifications" }
 *               newFeedback: { type: boolean }
 *               statusChanges: { type: boolean }
 *               newComments: { type: boolean }
 *               conversationAssigned: { type: boolean }
 *               conversationMentions: { type: boolean }
 *               taskAssigned: { type: boolean }
 *               taskMentions: { type: boolean, description: "Being mentioned in a task description or comment" }
 *               taskFollowing: { type: boolean, description: "Status changes, comments and assignee changes on tasks you follow" }
 *               taskDueReminders: { type: boolean, description: "A reminder on the due date of your tasks" }
 *               githubSync: { type: boolean, description: "GitHub issues imported as your tasks, and sync conflicts on your tasks" }
 *               taskPlanSuggestions: { type: boolean, description: "Plan changes an agent or a teammate proposed in a project you administer" }
 *               orderUpdates: { type: boolean, description: "Parcels of things you asked for or ordered" }
 *               taskReminderHour: { type: integer, minimum: 0, maximum: 23, description: "Local hour due-date reminders are sent at (default 9)" }
 *               taskReminderTimeZone: { type: string, description: "IANA timezone of due-date reminders, e.g. Europe/Oslo" }
 *               marketingDigest: { type: boolean, description: "Daily Marketing mentions digest email, with the week's recommended actions on Mondays (team admins only receive it)" }
 *             additionalProperties:
 *               type: boolean
 *               description: "Delivery channel of a row: <preference>Push or <preference>Email, e.g. taskAssignedEmail. Push is offered on every row with a switch; Email on taskAssigned and taskDueReminders. Emails are collected for 10 minutes and sent as one message."
 *     responses:
 *       200: { description: "The full stored preferences object after the merge" }
 *       400: { description: "Validation failed" }
 *       401: { description: "Not authenticated" }
 */
import { z } from 'zod'
import { createSuccessResponse } from '~/server/utils/response'
import { requireAuth } from '~/server/utils/auth-middleware'
import { validateBody } from '~/server/utils/validation'
import { mergeNotificationPreferences } from '~/server/utils/notifications'
import { isValidReportingTimezone } from '~/server/utils/support-reporting-calendar'
import { channelPreferenceDefaults } from '~/lib/notification-channels'

// Keys must stay in step with `DEFAULT_PREFERENCES` in `preferences.get.ts`
// and `PREFERENCE_KEY_BY_TYPE` in `server/utils/notification-preference-keys.ts`: a key
// missing here is silently dropped, so its toggle appears to work and then
// resets on reload.
const preferencesSchema = z.object({
  emailNotifications: z.boolean().optional(),
  inAppNotifications: z.boolean().optional(),
  pushNotifications: z.boolean().optional(),
  newFeedback: z.boolean().optional(),
  statusChanges: z.boolean().optional(),
  newComments: z.boolean().optional(),
  conversationAssigned: z.boolean().optional(),
  conversationMentions: z.boolean().optional(),
  taskAssigned: z.boolean().optional(),
  taskMentions: z.boolean().optional(),
  taskFollowing: z.boolean().optional(),
  taskDueReminders: z.boolean().optional(),
  githubSync: z.boolean().optional(),
  taskPlanSuggestions: z.boolean().optional(),
  orderUpdates: z.boolean().optional(),
  taskReminderHour: z.number().int().min(0).max(23).optional(),
  taskReminderTimeZone: z.string().max(100).refine(isValidReportingTimezone, 'Unknown timezone').optional(),
  marketingDigest: z.boolean().optional(),
  // `taskAssignedEmail`, `newFeedbackPush`, ...: only the channels each row offers.
  ...Object.fromEntries(Object.keys(channelPreferenceDefaults()).map((key) => [key, z.boolean().optional()])),
})

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  const body = await validateBody(event, preferencesSchema)

  // Merged in SQL, so concurrent saves of other keys (or other settings) are kept.
  const updatedPrefs = await mergeNotificationPreferences(session.user.id, body)

  return createSuccessResponse(updatedPrefs)
})
