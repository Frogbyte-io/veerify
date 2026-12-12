import { eq, sql } from 'drizzle-orm'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { MY_TASKS_URL, PROJECT_TASKS_URL, SIDEBAR_NAV_GROUPS } from '~/lib/sidebar-nav'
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
  // A patch is what the person sees now: it is never migrated again (`tasksSplit`).
  const normalized = normalizeNavPreferences({ ...patch, tasksSplit: true }, SIDEBAR_NAV_GROUPS)
  const fields: Partial<NavPreferences> & { tasksSplit: true } = { tasksSplit: true }
  if ('hidden' in patch) fields.hidden = normalized.hidden
  if ('mobileTabs' in patch) fields.mobileTabs = normalized.mobileTabs
  const nav = sql`coalesce(${user.settings} -> 'navigation', '{}'::jsonb)`
  // Saving without `hidden` (only the tabs) on preferences from before Stage 12E: the migration of a hidden Tasks is
  // stored in the same statement, so a concurrent save of `hidden` is never overwritten by a stale copy.
  const migrated =
    'hidden' in patch
      ? sql`'{}'::jsonb`
      : sql`case when coalesce((${nav} ->> 'tasksSplit')::boolean, false) = false
          and coalesce(${nav} -> 'hidden', '[]'::jsonb) ? ${MY_TASKS_URL}
          and not (coalesce(${nav} -> 'hidden', '[]'::jsonb) ? ${PROJECT_TASKS_URL})
        then jsonb_build_object('hidden', (${nav} -> 'hidden') || to_jsonb(${PROJECT_TASKS_URL}::text))
        else '{}'::jsonb end`
  const [row] = await db
    .update(user)
    .set({
      settings: sql`coalesce(${user.settings}, '{}'::jsonb) || jsonb_build_object('navigation', ${nav} || ${migrated} || ${JSON.stringify(fields)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(user.id, userId))
    .returning({ settings: user.settings })
  return normalizeNavPreferences(row?.settings?.navigation, SIDEBAR_NAV_GROUPS)
}
