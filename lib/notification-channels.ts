/**
 * Where each kind of notification is delivered besides the in-app bell. Settings → Notifications shows one
 * "Send to" menu per row with a checkbox per channel the row offers.
 *
 * Choices are stored as flat keys in `user.settings.notificationPreferences`: `<preference><Channel>`, e.g.
 * `taskAssignedEmail`, so saves of different rows merge without overwriting each other. Unset keys use the
 * defaults below. A new channel (Discord, Dot, ...) is one more entry in `NOTIFICATION_CHANNELS` plus the
 * preferences that offer it.
 */

export const NOTIFICATION_CHANNELS = [
  { key: 'push', label: 'Push', suffix: 'Push' },
  { key: 'email', label: 'Email', suffix: 'Email' },
] as const

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]['key']

/**
 * The channels each preference offers, and whether each is on until the user chooses. Every row offers push
 * (a mirror of the in-app notification); email is collected for 10 minutes and sent as one message
 * (`server/services/notification-email/`). Offering email on a row also needs its type in
 * `EMAIL_NOTIFICATION_TYPES` (`queue.ts`), a queue call where it is stored and a `liveItem` case (`digest.ts`).
 */
export const PREFERENCE_CHANNELS: Record<string, Partial<Record<NotificationChannel, boolean>>> = {
  newFeedback: { push: true },
  statusChanges: { push: true },
  newComments: { push: true },
  conversationAssigned: { push: true },
  conversationMentions: { push: true },
  taskAssigned: { push: true, email: true },
  taskMentions: { push: true },
  taskFollowing: { push: true },
  taskDueReminders: { push: true, email: true },
  githubSync: { push: true },
  taskPlanSuggestions: { push: true },
  orderUpdates: { push: true },
}

/** `taskAssigned` + `email` → `taskAssignedEmail`. */
export function channelPreferenceKey(preference: string, channel: NotificationChannel): string {
  const entry = NOTIFICATION_CHANNELS.find((c) => c.key === channel)!
  return `${preference}${entry.suffix}`
}

/** Every stored channel key with its default, e.g. `{ taskAssignedEmail: true, taskAssignedPush: true, ... }`. */
export function channelPreferenceDefaults(): Record<string, boolean> {
  const defaults: Record<string, boolean> = {}
  for (const [preference, channels] of Object.entries(PREFERENCE_CHANNELS)) {
    for (const channel of NOTIFICATION_CHANNELS) {
      const value = channels[channel.key]
      if (value !== undefined) defaults[channelPreferenceKey(preference, channel.key)] = value
    }
  }
  return defaults
}

/** The channels a preference offers, in menu order. */
export function channelsOf(preference: string): NotificationChannel[] {
  const offered = PREFERENCE_CHANNELS[preference] ?? {}
  return NOTIFICATION_CHANNELS.filter((c) => offered[c.key] !== undefined).map((c) => c.key)
}

/**
 * Whether `channel` is chosen for `preference` in these stored preferences. A channel the preference does not
 * offer is off; an unset one uses its default. The row's own switch and the master switches are checked by the
 * caller.
 */
export function prefersChannelFor(
  prefs: Record<string, unknown> | null | undefined,
  preference: string,
  channel: NotificationChannel
): boolean {
  const fallback = PREFERENCE_CHANNELS[preference]?.[channel]
  if (fallback === undefined) return false
  const stored = prefs?.[channelPreferenceKey(preference, channel)]
  return typeof stored === 'boolean' ? stored : fallback
}

/** Is any row set to send email? (The address field is shown only then.) */
export function anyEmailChosen(prefs: Record<string, unknown> | null | undefined): boolean {
  return Object.keys(PREFERENCE_CHANNELS).some(
    (preference) => prefs?.[preference] !== false && prefersChannelFor(prefs, preference, 'email')
  )
}
