import { beforeEach, describe, expect, it, vi } from 'vitest'

// Which message each webhook receives from dispatchDiscordEvent: @here only for monitor_down on opted-in webhooks.
const state = vi.hoisted(() => ({
  webhooks: [] as Array<{ id: string; projectId: string; encryptedUrl: string; mentionOnDown: boolean }>,
  sent: [] as Array<{ url: string; content: unknown; mentions: unknown }>,
}))

vi.mock('~/server/database/drizzle', () => {
  let call = 0
  const select = () => ({
    from: () => ({
      where: () => {
        // First select: the webhooks; second: the project for the embed context.
        const rows = call++ % 2 === 0 ? state.webhooks : [{ name: 'Acme', settings: {} }]
        return Object.assign(Promise.resolve(rows), { limit: async () => rows })
      },
    }),
  })
  const update = () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) })
  return { db: { select, update } }
})

vi.mock('~/server/utils/secrets', () => ({
  encryptSecret: (plain: string) => plain,
  decryptSecret: (payload: string) => payload,
}))

vi.mock('~/server/services/discord/client', () => ({
  sendDiscordMessage: async (url: string, message: { content?: unknown; allowed_mentions?: unknown }) => {
    state.sent.push({ url, content: message.content, mentions: message.allowed_mentions })
    return { ok: true, gone: false, rateLimited: false }
  },
}))

const { dispatchDiscordEvent } = await import('~/server/services/discord/dispatch')

const monitor = { id: 'm1', projectId: 'p1', name: 'Site', target: 'https://example.com' }

describe('dispatchDiscordEvent mentions', () => {
  beforeEach(() => {
    state.sent = []
    state.webhooks = [
      { id: 'w1', projectId: 'p1', encryptedUrl: 'https://hook/opted-in', mentionOnDown: true },
      { id: 'w2', projectId: 'p1', encryptedUrl: 'https://hook/plain', mentionOnDown: false },
    ]
  })

  it('pings @here only on monitor_down, only for webhooks that opted in', async () => {
    await dispatchDiscordEvent('p1', { type: 'monitor_down', monitor, cause: 'HTTP 500', startedAt: new Date() })
    const byUrl = Object.fromEntries(state.sent.map((s) => [s.url, s]))
    expect(byUrl['https://hook/opted-in']).toMatchObject({ content: '@here', mentions: { parse: ['everyone'] } })
    expect(byUrl['https://hook/plain'].content).toBeUndefined()
    expect(byUrl['https://hook/plain'].mentions).toEqual({ parse: [] })
  })

  it('never pings on monitor_up, even for opted-in webhooks', async () => {
    await dispatchDiscordEvent('p1', { type: 'monitor_up', monitor, message: 'ok', downMinutes: 4 })
    expect(state.sent).toHaveLength(2)
    for (const s of state.sent) {
      expect(s.content).toBeUndefined()
      expect(s.mentions).toEqual({ parse: [] })
    }
  })
})
