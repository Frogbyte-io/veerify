import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { user } from '../../server/database/schema/auth'
import { mergeNotificationPreferences } from '../../server/utils/notifications'

const userId = `notification_prefs_merge_${randomUUID()}`

describe('merging notification preferences (real Postgres)', () => {
  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: userId,
      email: `${userId}@example.com`,
      settings: { lastContext: { scope: 'all' }, notificationPreferences: { taskMentions: false } },
    })
  })
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, userId))
  })

  it('keeps both of two concurrent saves of different keys, and the other settings', async () => {
    for (let round = 0; round < 5; round++) {
      await Promise.all([
        mergeNotificationPreferences(userId, { taskFollowing: round % 2 === 0 }),
        mergeNotificationPreferences(userId, { taskReminderTimeZone: `Europe/Oslo` }),
        mergeNotificationPreferences(userId, { taskReminderHour: round }),
      ])
      const [row] = await db.select({ settings: user.settings }).from(user).where(eq(user.id, userId))
      expect(row!.settings).toEqual({
        lastContext: { scope: 'all' },
        notificationPreferences: {
          taskMentions: false,
          taskFollowing: round % 2 === 0,
          taskReminderTimeZone: 'Europe/Oslo',
          taskReminderHour: round,
        },
      })
    }
  })

  it('starts from empty preferences when none are stored', async () => {
    await db.update(user).set({ settings: null }).where(eq(user.id, userId))
    expect(await mergeNotificationPreferences(userId, { taskDueReminders: false })).toEqual({ taskDueReminders: false })
  })
})
