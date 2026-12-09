import { beforeEach, describe, expect, it, vi } from 'vitest'

/** S3: a failed delivery is logged by id, event, error name and Postgres code, never with its message. */
const state = vi.hoisted(() => ({
  logged: [] as unknown[],
  error: null as unknown,
  headers: {} as Record<string, string>,
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data?: unknown }) =>
  Object.assign(new Error(input.statusMessage), input)
)
vi.stubGlobal('getHeader', (_event: unknown, name: string) => state.headers[name])
vi.stubGlobal('setResponseStatus', () => {})

vi.mock('~/server/utils/rate-limit', () => ({
  requireRateLimit: async () => undefined,
  rateLimits: { webhook: { maxRequests: 1000, windowSeconds: 60 } },
}))
vi.mock('~/server/services/github/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/server/services/github/config')>()),
  requireGithubApp: () => ({ webhookSecret: 's' }),
}))
vi.mock('~/server/utils/json-body-limit', () => ({
  readRawBodyWithLimit: async () => Buffer.from('{"action":"opened"}'),
}))
vi.mock('~/server/utils/logger', () => ({
  createLogger: () => ({
    error: (...args: unknown[]) => state.logged.push(args),
    info: () => {},
    warn: () => {},
  }),
}))
vi.mock('~/server/services/github/webhooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/server/services/github/webhooks')>()
  return {
    ...actual,
    verifyWebhookSignature: () => true,
    handleWebhookDelivery: async () => {
      throw state.error
    },
  }
})

describe('GitHub webhook route logging', () => {
  beforeEach(() => {
    state.logged = []
    state.headers = {
      'x-hub-signature-256': 'sha256=abc',
      'x-github-delivery': 'delivery-1',
      'x-github-event': 'issues',
    }
  })

  it('logs the delivery, event, error name and Postgres code, never the message', async () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' })
    state.error = Object.assign(
      new Error('Failed query: insert into "task" ... params: Secret roadmap,Private issue body'),
      { name: 'DrizzleQueryError', cause: pg }
    )
    const { default: handler } = await import('../server/api/github/app/webhook.post')
    await expect((handler as (event: unknown) => Promise<unknown>)({})).rejects.toMatchObject({ statusCode: 500 })
    expect(state.logged).toEqual([
      [
        'GitHub webhook delivery failed',
        { deliveryId: 'delivery-1', event: 'issues', errorName: 'DrizzleQueryError', code: '23505' },
      ],
    ])
    expect(JSON.stringify(state.logged)).not.toMatch(/Secret roadmap|Private issue body|duplicate key/)
    // Importing the route loads the whole GitHub sync module graph, which can take over 5 s in a busy parallel run.
  }, 20_000)
})
