import { describe, expect, it, vi } from 'vitest'
import { subscribeTaskChannels } from '~/lib/tasks-realtime'

function fakeRealtime() {
  const handlers = new Map<string, { onEvent?: (envelope: Record<string, unknown>) => void }>()
  const unsubscribed: string[] = []
  return {
    handlers,
    unsubscribed,
    subscribe: vi.fn((channel: string, h: { onEvent?: (envelope: Record<string, unknown>) => void }) => {
      handlers.set(channel, h)
      return () => unsubscribed.push(channel)
    }),
  }
}

describe('subscribeTaskChannels', () => {
  it('listens on each project and the user channel and only reacts to their own tasks.changed', () => {
    const realtime = fakeRealtime()
    const onChange = vi.fn()
    const stop = subscribeTaskChannels(realtime, { projectIds: ['p1', 'p2'], userId: 'u1' }, onChange)
    expect([...realtime.handlers.keys()]).toEqual(['project:p1', 'project:p2', 'user:u1'])
    realtime.handlers.get('project:p1')!.onEvent!({ type: 'tasks.changed', projectId: 'p1' })
    realtime.handlers.get('project:p1')!.onEvent!({ type: 'tasks.changed', projectId: 'p2' })
    realtime.handlers.get('project:p2')!.onEvent!({ type: 'conversation.updated', projectId: 'p2' })
    realtime.handlers.get('user:u1')!.onEvent!({ type: 'tasks.changed', userId: 'u1' })
    realtime.handlers.get('user:u1')!.onEvent!({ type: 'tasks.changed', userId: 'u2' })
    expect(onChange).toHaveBeenCalledTimes(2)
    stop()
    expect(realtime.unsubscribed).toEqual(['project:p1', 'project:p2', 'user:u1'])
  })

  it('caps project channels at 20 and skips the user channel without a user', () => {
    const realtime = fakeRealtime()
    const ids = Array.from({ length: 30 }, (_, i) => `p${i}`)
    subscribeTaskChannels(realtime, { projectIds: ids, userId: null }, vi.fn())
    expect(realtime.handlers.size).toBe(20)
  })

  it('does nothing without a realtime client', () => {
    expect(() => subscribeTaskChannels(null, { projectIds: ['p1'], userId: 'u1' }, vi.fn())()).not.toThrow()
  })
})
