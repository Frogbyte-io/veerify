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
// Set when subscribe hung: its transaction still holds the only connection, so teardown would hang behind it.
let hung = false

describe('OAuth connection with a pool of one connection (real Postgres)', () => {
  beforeAll(async () => {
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
    if (hung) return // fixtures stay behind (random ids); only after this test has caught a regression
    await f.teardown()
    await cleanupClients()
  })

  it('r9-1: an All projects subscription completes without a second connection', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const subscribed = await Promise.race([
      events.subscribe(ctx, {
        name: 'feedback.created',
        arguments: {},
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/pool-one', secret: SECRET },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          hung = true
          reject(new Error('subscribe hung on the pool'))
        }, 5000)
      }),
    ]).finally(() => clearTimeout(timer))
    const [row] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.id, subscribed.id))
    expect(row!.projectIds).toEqual(expect.arrayContaining([f.proj.id, f.other.id]))
  })
})
