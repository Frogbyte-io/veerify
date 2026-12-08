/**
 * Due-date reminders go out at the user's reminder hour in their timezone (`taskReminderTimeZone` in the
 * notification preferences). That timezone is the browser's: the Tasks pages and Settings → Notifications send it
 * once per app load, so it follows the user when they travel.
 */
// The save of this app load; a second caller waits for the same one.
let saving: Promise<void> | null = null

export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/** Forgets this app load's save, so the next user to sign in in this tab saves theirs. Call on sign-out and sign-in. */
export function forgetReminderTimeZone(): void {
  saving = null
}

/** Saves the browser timezone for reminders, once per app load; callers share the one save. Never throws. */
export function rememberReminderTimeZone(): Promise<void> {
  if (!import.meta.client) return Promise.resolve()
  if (saving) return saving
  const timeZone = browserTimeZone()
  if (!timeZone) return Promise.resolve()
  const save: Promise<void> = $fetch('/api/notifications/preferences', {
    method: 'PUT',
    body: { taskReminderTimeZone: timeZone },
  }).then(
    () => undefined,
    () => {
      // Next caller tries again (unless a newer save has taken its place).
      if (saving === save) saving = null
    }
  )
  saving = save
  return save
}
