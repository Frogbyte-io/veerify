import { auth } from '~/lib/auth'
import { getAuthHeaders } from '~/server/utils/auth-headers'
import { loadNavPreferences } from '~/server/utils/nav-preferences'
import { NAV_PREFERENCES_STATE_KEY, defaultNavPreferences } from '~/lib/nav-preferences'

export default defineNuxtPlugin(async () => {
  const event = useRequestEvent()
  if (!event) return

  try {
    const session = await auth.api.getSession({
      headers: getAuthHeaders(event),
    })

    const sessionRecord = session?.session as { activeOrganizationId?: string | null } | null | undefined
    useState('hasActiveOrganization', () => (session?.user ? !!sessionRecord?.activeOrganizationId : null))

    // The menu renders with the user's hidden entries and tabs from the first paint.
    if (session?.user) {
      const prefs = await loadNavPreferences(session.user.id).catch(() => defaultNavPreferences())
      useState(NAV_PREFERENCES_STATE_KEY, () => prefs)
    }
  } catch {
    useState('hasActiveOrganization', () => null)
  }
})
