import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// The smallest supported pool: a request that holds a transaction must never need a second connection.
process.env.PG_POOL_MAX = '1'

const { eq } = await import('drizzle-orm')
const { db } = await import('../../server/database/drizzle')
const schema = await import('../../server/database/schema/oauth')
const events = await import('../../server/services/mcp-events/subscriptions')
const { taskFixture } = await import('./task-fixtures')
const { cleanupClients, connect } = await import('./oauth-helpers')

const f = taskFixture('pool_one')
const SECRET = `whsec_${Buffer.alloc(32, 7).toString('base64')}`
// A request that waits for a second connection gives up after this instead of waiting for ever: its transaction
// then rolls back and frees the only connection, so the teardown below still runs (test-local; the app has none).
const CHECKOUT_TIMEOUT_MS = 2_000
const pool = (db as unknown as { $client: { options: { connectionTimeoutMillis?: number } } }).$client
const previousCheckoutTimeout = pool.options.connectionTimeoutMillis
// What the test started, settled before teardown.
let pending: Promise<unknown> | null = null

describe('OAuth connection with a pool of one connection (real Postgres)', () => {
  beforeAll(async () => {
    pool.options.connectionTimeoutMillis = CHECKOUT_TIMEOUT_MS
    await f.setup()
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      return { status: 200, body: '' }
    })
  })

  afterAll(async () => {
    events.setEventSenderForTests(null)
    events.setCallbackCheckForTests(null)
    // A subscribe that needed a second connection has given up by now (checkout timeout) and released the only one.
    await pending?.catch(() => {})
    pool.options.connectionTimeoutMillis = previousCheckoutTimeout
    await f.teardown()
    await cleanupClients()
  })

  it('r9-1: an All projects subscription completes without a second connection', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    const subscribing = events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/pool-one', secret: SECRET },
    })
    pending = subscribing
    const subscribed = await subscribing.catch((error: Error) => {
      if (/timeout exceeded when trying to connect/.test(error.message)) {
        throw new Error('subscribe needed a second connection while holding the only one')
      }
      throw error
    })
    const [row] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.id, subscribed.id))
    expect(row!.projectIds).toEqual(expect.arrayContaining([f.proj.id, f.other.id]))
  })
})
