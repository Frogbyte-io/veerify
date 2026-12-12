import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { loadNavPreferences, saveNavPreferences } from '../../server/utils/nav-preferences'

const userId = `task_nav_entries_${randomUUID()}`

describe('Tasks menu entries: a hidden Tasks migrates once (real Postgres)', () => {
  beforeAll(async () => {
    await db.insert(user).values({ id: userId, name: 'Nav', email: `${userId}@example.com` })
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, userId))
  })

  it('hides the new project Tasks too, keeps it on a tabs-only save, and stops once hidden is saved', async () => {
    await db
      .update(user)
      .set({ settings: { navigation: { hidden: ['/tasks'], mobileTabs: null } } })
      .where(eq(user.id, userId))
    expect((await loadNavPreferences(userId)).hidden).toEqual(['/tasks', '/tasks?project=active'])
    // Saving only the tabs stores the migrated entry in the same statement; showing the project entry again sticks.
    await saveNavPreferences(userId, { mobileTabs: ['/tasks'] })
    expect((await loadNavPreferences(userId)).hidden).toEqual(['/tasks', '/tasks?project=active'])
    await saveNavPreferences(userId, { hidden: ['/tasks'] })
    expect((await loadNavPreferences(userId)).hidden).toEqual(['/tasks'])
  })
})
