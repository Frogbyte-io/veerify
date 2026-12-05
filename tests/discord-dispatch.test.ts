import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A minimal drizzle stand-in: records every update's `set()` and hands back a failure count.
const state = vi.hoisted(() => ({ sets: [] as Array<Record<string, unknown>>, failuresAfterIncrement: 1 }))

vi.mock('~/server/database/drizzle', () => {
  const update = () => {
    const chain = {
      set(values: Record<string, unknown>) {
        state.sets.push(values)
        return chain
      },
      where() {
        return Object.assign(Promise.resolve(undefined), {
          returning: async () => [{ consecutiveFailures: state.failuresAfterIncrement }],
        })
      },
    }
    return chain
  }
  return { db: { update } }
})

vi.mock('~/server/utils/secrets', () => ({
  encryptSecret: (plain: string, aad: string) => `enc(${aad}|${plain})`,
  decryptSecret: (payload: string, aad: string) => {
    const match = /^enc\((.*?)\|(.*)\)$/.exec(payload)
    if (!match || match[1] !== aad) throw new Error('bad')
    return match[2]
  },
}))

const dispatch = await import('~/server/services/discord/dispatch')

const URL_ = 'https://discord.com/api/webhooks/123456789012345678/token-token-token-token-token'
const message = { username: 'Veerify', embeds: [], allowed_mentions: { parse: [] as [] } }

function respond(status: number, body: unknown = null) {
  return {
    fetch: (async () => new Response(body === null ? null : JSON.stringify(body), { status })) as typeof fetch,
    buckets: new Map<string, number>(),
    sleep: async () => {},
  }
}

beforeEach(() => {
  state.sets = []
  state.failuresAfterIncrement = 1
})

describe('discord dispatch', () => {
  it('encrypts URLs bound to the webhook id', () => {
    const payload = dispatch.encryptDiscordWebhookUrl('w1', URL_)
    expect(dispatch.decryptDiscordWebhookUrl({ id: 'w1', encryptedUrl: payload })).toBe(URL_)
    expect(() => dispatch.decryptDiscordWebhookUrl({ id: 'w2', encryptedUrl: payload })).toThrow()
  })

  it('resets the failure count after a delivery', async () => {
    const row = { id: 'w1', projectId: 'p1', encryptedUrl: dispatch.encryptDiscordWebhookUrl('w1', URL_) }
    const result = await dispatch.deliverToDiscordWebhook(row, message, respond(204))
    expect(result.ok).toBe(true)
    expect(state.sets).toHaveLength(1)
    expect(state.sets[0]).toMatchObject({ consecutiveFailures: 0 })
    expect(state.sets[0].lastDeliveredAt).toBeInstanceOf(Date)
  })

  it('records the error on a failed delivery without disabling', async () => {
    const row = { id: 'w1', projectId: 'p1', encryptedUrl: dispatch.encryptDiscordWebhookUrl('w1', URL_) }
    state.failuresAfterIncrement = 1
    const result = await dispatch.deliverToDiscordWebhook(row, message, respond(404, { message: 'Unknown Webhook' }))
    expect(result).toMatchObject({ ok: false, gone: true })
    expect(state.sets).toHaveLength(1)
    expect(state.sets[0].lastError).toContain('Unknown Webhook')
    expect(state.sets.some((s) => s.enabled === false)).toBe(false)
  })

  it('switches the webhook off after repeated 404s', async () => {
    const row = { id: 'w1', projectId: 'p1', encryptedUrl: dispatch.encryptDiscordWebhookUrl('w1', URL_) }
    state.failuresAfterIncrement = dispatch.GONE_FAILURES_TO_DISABLE
    await dispatch.deliverToDiscordWebhook(row, message, respond(404))
    expect(state.sets).toHaveLength(2)
    expect(state.sets[1]).toMatchObject({ enabled: false, disabledReason: dispatch.DISABLED_REASON_GONE })
  })

  it('never switches a webhook off for rate limits or server errors', () => {
    const failures = dispatch.GONE_FAILURES_TO_DISABLE + 5
    expect(
      dispatch.shouldAutoDisable({ ok: false, status: 500, gone: false, rateLimited: false, error: 'x' }, failures)
    ).toBe(false)
    expect(
      dispatch.shouldAutoDisable({ ok: false, status: 429, gone: false, rateLimited: true, error: 'x' }, failures)
    ).toBe(false)
    expect(
      dispatch.shouldAutoDisable({ ok: false, status: 401, gone: true, rateLimited: false, error: 'x' }, failures)
    ).toBe(true)
  })

  it('records an undecryptable URL as an error instead of throwing', async () => {
    const row = { id: 'w1', projectId: 'p1', encryptedUrl: 'garbage' }
    const result = await dispatch.deliverToDiscordWebhook(row, message, respond(204))
    expect(result).toMatchObject({ ok: false, gone: false })
    if (!result.ok) expect(result.error).toContain('SECRETS_ENCRYPTION_KEY')
  })
})

describe('imports never reach Discord', () => {
  // The import committer applies records directly and suppresses every side effect; it must not call any
  // module that fans out to Discord.
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
    })
  }

  it('has no import path into the Discord dispatcher or the notification fan-out', () => {
    const offenders = files('server/services/imports').filter((path) =>
      /services\/discord|utils\/notifications|utils\/inbound-intake|utils\/sla-sweeper/.test(readFileSync(path, 'utf8'))
    )
    expect(offenders).toEqual([])
  })
})
