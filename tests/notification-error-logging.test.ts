import { beforeEach, describe, expect, it, vi } from 'vitest'

/** S3: a failed notification insert is logged with the type and the error's name and code, never its message. */
const state = vi.hoisted(() => ({ logged: [] as unknown[] }))

vi.mock('~/server/utils/logger', () => ({
  createLogger: () => ({
    error: (...args: unknown[]) => state.logged.push(args),
    info: () => {},
    warn: () => {},
  }),
}))
vi.mock('~/server/services/realtime', () => ({ publishRealtime: async () => {}, userChannel: (id: string) => id }))
vi.mock('~/server/services/push', () => ({ sendPushToUser: async () => {} }))
vi.mock('~/server/utils/project-summary', () => ({ listProjectMembers: async () => [] }))
vi.mock('~/server/database/drizzle', () => ({
  db: {
    insert: () => ({
      values: () => ({
        returning: async () => {
          // What Drizzle throws: the failed query with its bound parameters in the message, the driver error as cause.
          throw Object.assign(
            new Error('Failed query: insert into "notification" params: Secret issue title,Secret excerpt'),
            {
              name: 'DrizzleQueryError',
              cause: Object.assign(new Error('insert violates foreign key constraint'), { code: '23503' }),
            }
          )
        },
      }),
    }),
  },
}))

describe('notification error logging', () => {
  beforeEach(() => {
    state.logged = []
  })

  it('logs the user, type, error name and Postgres code only', async () => {
    const { createNotification } = await import('../server/utils/notifications')
    await expect(
      createNotification({
        userId: 'user-1',
        type: 'task_imported',
        title: 'Secret issue title',
        body: 'Secret excerpt',
      })
    ).resolves.toBeNull()
    expect(state.logged).toEqual([
      [
        'Failed to create notification',
        { userId: 'user-1', type: 'task_imported', errorName: 'DrizzleQueryError', code: '23503' },
      ],
    ])
    expect(JSON.stringify(state.logged)).not.toMatch(/Secret|foreign key/)
  })
})
