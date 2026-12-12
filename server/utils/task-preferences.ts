import { eq, sql } from 'drizzle-orm'
import { VIEW_LAYOUTS, type ViewLayout } from '~/lib/task-view-config'
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'

/** Per-user Tasks preferences (`user.settings.tasks`, Stage 12E). */
export type TaskPreferences = {
  /** The layout a project's Tasks (the menu's project entry) opens with: the last one used there. */
  projectLayout: ViewLayout
}

export function normalizeTaskPreferences(raw: unknown): TaskPreferences {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const layout = value.projectLayout
  return {
    projectLayout: (VIEW_LAYOUTS as readonly unknown[]).includes(layout) ? (layout as ViewLayout) : 'board',
  }
}

export async function loadTaskPreferences(userId: string): Promise<TaskPreferences> {
  const [row] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, userId)).limit(1)
  return normalizeTaskPreferences(row?.settings?.tasks)
}

/** Merged in SQL, like the navigation preferences: other settings saved at the same time are kept. */
export async function saveTaskPreferences(userId: string, patch: Partial<TaskPreferences>): Promise<TaskPreferences> {
  const [row] = await db
    .update(user)
    .set({
      settings: sql`coalesce(${user.settings}, '{}'::jsonb) || jsonb_build_object('tasks', coalesce(${user.settings} -> 'tasks', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(user.id, userId))
    .returning({ settings: user.settings })
  return normalizeTaskPreferences(row?.settings?.tasks)
}
