/**
 * Due-date reminders go out at the user's reminder hour in their timezone (`taskReminderTimeZone` in the
 * notification preferences). That timezone is the browser's: the Tasks pages and Settings → Notifications send it
 * once per app load, so it follows the user when they travel.
 */
let sent = false

export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/** Saves the browser timezone for reminders, once per app load. Never throws. */
export async function rememberReminderTimeZone(): Promise<void> {
  if (sent || !import.meta.client) return
  const timeZone = browserTimeZone()
  if (!timeZone) return
  sent = true
  try {
    await $fetch('/api/notifications/preferences', { method: 'PUT', body: { taskReminderTimeZone: timeZone } })
  } catch {
    // Next app load tries again.
    sent = false
  }
}
