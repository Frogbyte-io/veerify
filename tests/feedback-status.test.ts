import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updated: null as Record<string, unknown> | null,
  selectRows: [] as unknown[],
  stored: [] as unknown[],
  hidden: [] as string[],
  history: [] as unknown[],
  notifyProjectMembers: vi.fn(async () => [] as string[]),
  notifyFeedbackSubscribers: vi.fn(async () => {}),
  queueDiscordEvent: vi.fn(),
  notifyLinkedFeedbackContacts: vi.fn(async () => {}),
  onFeedbackStatusChanged: vi.fn(async () => {}),
  sendStatusChangeNotificationEmail: vi.fn(async () => {}),
}))

vi.mock('~/server/database/drizzle', async () => {
  const { feedback, project } = await import('~/server/database/schema/feedback')
  const rowsOf = (table: unknown) =>
    table === feedback
      ? mocks.stored
      : table === project
        ? [{ hiddenFeedbackStatuses: mocks.hidden }]
        : mocks.selectRows
  const db = {
    select: () => {
      let table: unknown
      const node: Record<string, unknown> = {
        from: (t: unknown) => ((table = t), node),
        where: () => node,
        for: () => node,
        then: (resolve: (value: unknown) => unknown) => resolve(rowsOf(table)),
      }
      return node
    },
    update: () => {
      const node: Record<string, unknown> = {
        set: () => node,
        where: () => node,
        returning: async () => (mocks.updated ? [mocks.updated] : []),
      }
      return node
    },
    insert: () => ({ values: async (rows: unknown[]) => void mocks.history.push(...rows) }),
    transaction: (run: (tx: unknown) => unknown) => run(db),
  }
  return { db }
})
vi.mock('~/server/utils/notifications', () => ({
  notifyProjectMembers: mocks.notifyProjectMembers,
  notifyFeedbackSubscribers: mocks.notifyFeedbackSubscribers,
}))
vi.mock('~/server/services/discord/dispatch', () => ({ queueDiscordEvent: mocks.queueDiscordEvent }))
vi.mock('~/server/utils/feedback-support-notifications', () => ({
  notifyLinkedFeedbackContacts: mocks.notifyLinkedFeedbackContacts,
}))
vi.mock('~/server/services/marketing/reviews/hooks', () => ({ onFeedbackStatusChanged: mocks.onFeedbackStatusChanged }))
vi.mock('~/lib/email', () => ({ sendStatusChangeNotificationEmail: mocks.sendStatusChangeNotificationEmail }))

const { allowedFeedbackStatuses, changeFeedbackStatus } = await import('~/server/utils/feedback-status')

const fb = { id: 'f1', projectId: 'p1', title: 'Dark mode', status: 'planned' } as never
const actor = { id: 'u1', name: 'Mara' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.selectRows = []
  mocks.stored = [fb]
  mocks.hidden = []
  mocks.history = []
})

describe('changeFeedbackStatus', () => {
  it('sends nothing when the status does not change', async () => {
    mocks.updated = { id: 'f1', projectId: 'p1', title: 'Dark mode', status: 'planned' }
    await changeFeedbackStatus(fb, 'planned', actor)
    expect(mocks.notifyProjectMembers).not.toHaveBeenCalled()
    expect(mocks.queueDiscordEvent).not.toHaveBeenCalled()
    expect(mocks.onFeedbackStatusChanged).not.toHaveBeenCalled()
    expect(mocks.history).toEqual([])
  })

  it('notifies members, Discord, linked contacts and the review hook once on a change', async () => {
    mocks.updated = { id: 'f1', projectId: 'p1', title: 'Dark mode', status: 'completed' }
    const result = await changeFeedbackStatus(fb, 'completed', actor)
    expect(result).toEqual(mocks.updated)
    expect(mocks.notifyProjectMembers).toHaveBeenCalledTimes(1)
    expect(mocks.notifyProjectMembers).toHaveBeenCalledWith(
      'p1',
      'u1',
      expect.objectContaining({ type: 'status_change', title: 'Status changed to "completed"' })
    )
    expect(mocks.queueDiscordEvent).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ from: 'planned', to: 'completed' })
    )
    expect(mocks.notifyLinkedFeedbackContacts).toHaveBeenCalledTimes(1)
    expect(mocks.onFeedbackStatusChanged).toHaveBeenCalledWith('f1')
    expect(mocks.history).toEqual([
      expect.objectContaining({
        feedbackId: 'f1',
        fromStatus: 'planned',
        toStatus: 'completed',
        source: 'user',
        actorUserId: 'u1',
      }),
    ])
  })

  it('a move to a private status is told to the team only', async () => {
    mocks.hidden = ['completed']
    mocks.selectRows = [{ email: 'fan@example.test', notifyChannel: 'email', token: 't' }]
    mocks.updated = { id: 'f1', projectId: 'p1', title: 'Dark mode', status: 'completed' }
    await changeFeedbackStatus(fb, 'completed', actor)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.notifyProjectMembers).toHaveBeenCalledTimes(1)
    expect(mocks.queueDiscordEvent).toHaveBeenCalledTimes(1)
    expect(mocks.onFeedbackStatusChanged).toHaveBeenCalledTimes(1)
    expect(mocks.notifyFeedbackSubscribers).not.toHaveBeenCalled()
    expect(mocks.sendStatusChangeNotificationEmail).not.toHaveBeenCalled()
    expect(mocks.notifyLinkedFeedbackContacts).not.toHaveBeenCalled()

    mocks.hidden = ['closed']
    await changeFeedbackStatus(fb, 'completed', actor)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.notifyFeedbackSubscribers).toHaveBeenCalledTimes(1)
    expect(mocks.sendStatusChangeNotificationEmail).toHaveBeenCalledTimes(1)
    expect(mocks.notifyLinkedFeedbackContacts).toHaveBeenCalledTimes(1)
  })
})

describe('allowedFeedbackStatuses', () => {
  it('falls back to the system statuses and prefers custom ones', async () => {
    mocks.selectRows = []
    expect(await allowedFeedbackStatuses('p1')).toContain('completed')
    mocks.selectRows = [{ value: 'shipped' }]
    expect(await allowedFeedbackStatuses('p1')).toEqual(['shipped'])
  })
})

describe('changeFeedbackStatus onlyFromCurrent', () => {
  it('writes and sends nothing when the post changed meanwhile', async () => {
    mocks.stored = [{ ...(fb as object), status: 'closed' }]
    expect(await changeFeedbackStatus(fb, 'completed', actor, { onlyFromCurrent: true })).toBeNull()
    expect(mocks.notifyProjectMembers).not.toHaveBeenCalled()
  })
})

describe('changeFeedbackStatus on a deleted post', () => {
  it('answers 404 like the route lookup and sends nothing', async () => {
    mocks.stored = []
    await expect(changeFeedbackStatus(fb, 'completed', actor)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.notifyProjectMembers).not.toHaveBeenCalled()
  })
})
