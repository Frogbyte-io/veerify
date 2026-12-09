import { describe, expect, it } from 'vitest'

import { prefersNotification } from '../server/utils/notifications'

describe('the GitHub sync notification preference', () => {
  it('gates imported issues and sync conflicts on its own, default on', () => {
    for (const type of ['task_imported', 'task_sync_conflict'] as const) {
      expect(prefersNotification(null, type)).toBe(true)
      expect(prefersNotification({ notificationPreferences: { githubSync: false } }, type)).toBe(false)
      // The task assignment toggle no longer covers them.
      expect(prefersNotification({ notificationPreferences: { taskAssigned: false } }, type)).toBe(true)
    }
    expect(prefersNotification({ notificationPreferences: { githubSync: false } }, 'task_assigned')).toBe(true)
  })
})
