import { eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { SIDEBAR_NAV_GROUPS } from '~/lib/sidebar-nav'
import { normalizeNavPreferences, type NavPreferences } from '~/lib/nav-preferences'

/** The user's navigation preferences (`user.settings.navigation`), cleaned against today's menu. */
export async function loadNavPreferences(userId: string): Promise<NavPreferences> {
  const [row] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, userId)).limit(1)
  return normalizeNavPreferences(row?.settings?.navigation, SIDEBAR_NAV_GROUPS)
}

/**
 * Replaces only the given fields, merged in SQL: saves of other fields (another device) and of other
 * settings made at the same time are kept.
 */
export async function saveNavPreferences(userId: string, patch: Partial<NavPreferences>): Promise<NavPreferences> {
  const normalized = normalizeNavPreferences(patch, SIDEBAR_NAV_GROUPS)
  const fields: Partial<NavPreferences> = {}
  if ('hidden' in patch) fields.hidden = normalized.hidden
  if ('mobileTabs' in patch) fields.mobileTabs = normalized.mobileTabs
  const [row] = await db
    .update(user)
    .set({
      settings: sql`coalesce(${user.settings}, '{}'::jsonb) || jsonb_build_object('navigation', coalesce(${user.settings} -> 'navigation', '{}'::jsonb) || ${JSON.stringify(fields)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(user.id, userId))
    .returning({ settings: user.settings })
  return normalizeNavPreferences(row?.settings?.navigation, SIDEBAR_NAV_GROUPS)
}
