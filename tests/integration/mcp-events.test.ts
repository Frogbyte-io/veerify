import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'
import type { ConnectionContext } from '../../server/mcp/connection/context'

vi.mock('../../server/utils/outbound-delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runOutboundDeliveryWorker: vi.fn(async () => undefined),
}))

const { db } = await import('../../server/database/drizzle')
const { feedback, project } = await import('../../server/database/schema/feedback')
const { oauthEventDelivery, oauthEventSubscription } = await import('../../server/database/schema/oauth')
const support = await import('../../server/database/schema/support')
const { task } = await import('../../server/database/schema/tasks')
const { createConnectionMcpServer } = await import('../../server/mcp/connection/server')
const events = await import('../../server/services/mcp-events/subscriptions')
const { runMcpEvents } = await import('../../server/services/mcp-events/dispatch')
const { verifyWebhookSignature } = await import('../../server/services/mcp-events/signing')
const { revokeConnectedApp } = await import('../../server/services/oauth/flow')
const { createTask } = await import('../../server/services/tasks/tasks')
const { createTaskComment } = await import('../../server/services/tasks/comments')
const { recordConversationActivity } = await import('../../server/utils/conversation-activity')
const { taskFixture } = await import('./task-fixtures')
const { cleanupClients, connect } = await import('./oauth-helpers')

const f = taskFixture('mcp_events')
const ids = {
  inbox: `mcp_events_inbox_${randomUUID()}`,
  contact: `mcp_events_contact_${randomUUID()}`,
  conv: `mcp_events_conv_${randomUUID()}`,
}
const ALL = ['feedback:read', 'tasks:read', 'tasks:write', 'inbox:read']
const SECRET = `whsec_${randomBytes(32).toString('base64')}`
const CALLBACK = 'https://receiver.example.test/mcp-events/cb'

type Received = { url: string; body: string; headers: Record<string, string> }
let received: Received[] = []
let answer: (req: Received) => { status: number; body?: string } = () => ({ status: 200 })

/** A receiver that echoes verification challenges and records every POST. */
function installReceiver() {
  events.setEventSenderForTests(async (url, init) => {
    const req = { url, ...init }
    received.push(req)
    const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
    if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    const reply = answer(req)
    return { status: reply.status, body: reply.body ?? '' }
  })
  events.setCallbackCheckForTests(async (raw) => String(raw))
}

async function mcpClient(ctx: ConnectionContext) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createConnectionMcpServer(ctx).connect(serverSide)
  const client = new Client({ name: 'events-test', version: '1' })
  await client.connect(clientSide)
  return client
}

const anyResult = z.object({}).passthrough()

async function rpc(client: Client, method: string, params: Record<string, unknown>) {
  try {
    return { result: (await client.request({ method, params } as never, anyResult)) as Record<string, any> }
  } catch (error) {
    return { error: error as { code: number; message: string; data?: Record<string, unknown> } }
  }
}

function subscribeParams(name: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { name, arguments: args, delivery: { mode: 'webhook', url: CALLBACK, secret: SECRET }, ...extra }
}

const deliveriesOf = (name: string) =>
  received
    .filter((r) => !r.body.includes('"verification"'))
    .map((r) => ({ ...r, json: JSON.parse(r.body) }))
    .filter((r) => r.json.name === name)

describe('MCP Events (real Postgres)', () => {
  let ctx: ConnectionContext
  let client: Client

  beforeAll(async () => {
    await f.setup()
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true, supportEnabled: true, feedbackEnabled: true } })
      .where(inArray(project.id, [f.proj.id, f.other.id]))
    await db.insert(support.supportInbox).values({
      id: ids.inbox,
      projectId: f.proj.id,
      name: 'Support',
      slug: `ev-${randomUUID().slice(0, 8)}`,
      emailAddress: `support-${randomUUID()}@example.com`,
    })
    await db
      .insert(support.supportInboxMember)
      .values({ id: randomUUID(), inboxId: ids.inbox, userId: f.memberId, role: 'agent' })
    await db
      .insert(support.contact)
      .values({ id: ids.contact, projectId: f.proj.id, name: 'Customer Carla', email: 'carla@example.org' })
    await db.insert(support.conversation).values({
      id: ids.conv,
      inboxId: ids.inbox,
      projectId: f.proj.id,
      contactId: ids.contact,
      displayId: 1,
      subject: 'Broken checkout',
      status: 'open',
    })
    ctx = (await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })).ctx
    installReceiver()
    client = await mcpClient(ctx)
    // The first pass only sets the producers' starting points (no history is replayed).
    await runMcpEvents()
  })

  afterEach(() => {
    received = []
    answer = () => ({ status: 200 })
  })

  afterAll(async () => {
    events.setEventSenderForTests(null)
    events.setCallbackCheckForTests(null)
    await client.close()
    await db.delete(task).where(inArray(task.projectId, [f.proj.id, f.other.id]))
    await db.delete(feedback).where(inArray(feedback.projectId, [f.proj.id, f.other.id]))
    await db.delete(support.conversation).where(eq(support.conversation.projectId, f.proj.id))
    await db.delete(support.supportInbox).where(eq(support.supportInbox.projectId, f.proj.id))
    await f.teardown()
    await cleanupClients()
  })

  it('advertises events and lists only events the grant may use', async () => {
    // The SDK client drops capabilities it does not know; the server sends `events: {}` in initialize.
    const capabilities = (
      createConnectionMcpServer(ctx).server as unknown as { getCapabilities(): Record<string, unknown> }
    ).getCapabilities()
    expect(capabilities).toMatchObject({ events: {}, tools: {} })
    const { result } = await rpc(client, 'events/list', {})
    const names = result!.events.map((e: { name: string }) => e.name)
    expect(names).toEqual(
      expect.arrayContaining(['inbox.message.received', 'task.assigned', 'task.due_soon', 'feedback.created'])
    )
    expect(result!.events[0]).toMatchObject({ delivery: ['webhook'] })
    const tasksOnly = await mcpClient(
      (await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })).ctx
    )
    const limited = (await rpc(tasksOnly, 'events/list', {})).result!.events.map((e: { name: string }) => e.name)
    expect(limited).not.toContain('inbox.message.received')
    expect(limited).toContain('task.created')
    await tasksOnly.close()
  })

  it('subscribes after a signed verification challenge, with a deterministic id', async () => {
    const first = await rpc(
      client,
      'events/subscribe',
      subscribeParams('inbox.message.received', { project: f.proj.id })
    )
    expect(first.error).toBeUndefined()
    expect(first.result).toMatchObject({ cursor: null, truncated: false })
    expect(first.result!.id).toMatch(/^sub_/)
    const [challenge] = received
    expect(JSON.parse(challenge!.body)).toMatchObject({ type: 'verification' })
    expect(challenge!.headers['x-mcp-subscription-id']).toBe(first.result!.id)
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        id: challenge!.headers['webhook-id']!,
        timestamp: challenge!.headers['webhook-timestamp']!,
        body: challenge!.body,
        header: challenge!.headers['webhook-signature']!,
      })
    ).toBe(true)
    // Same key, same id; a slug names the same project.
    const again = await rpc(
      client,
      'events/subscribe',
      subscribeParams('inbox.message.received', { project: f.proj.id })
    )
    expect(again.result!.id).toBe(first.result!.id)
    const refresh = Date.parse(again.result!.refreshBefore) - Date.now()
    expect(refresh).toBeGreaterThan(23 * 3600_000)
    expect(refresh).toBeLessThanOrEqual(24 * 3600_000 + 1000)
    const short = await rpc(
      client,
      'events/subscribe',
      subscribeParams('inbox.message.received', { project: f.proj.id }, { ttlMs: 1 })
    )
    expect(Date.parse(short.result!.refreshBefore) - Date.now()).toBeLessThanOrEqual(61_000)
    await rpc(client, 'events/subscribe', subscribeParams('inbox.message.received', { project: f.proj.id }))
  })

  it('refuses bad subscriptions with the defined error codes', async () => {
    const codes = async (params: Record<string, unknown>) => (await rpc(client, 'events/subscribe', params)).error?.code
    expect(await codes(subscribeParams('nope.event'))).toBe(-32023)
    expect(
      await codes({
        ...subscribeParams('task.created'),
        delivery: { mode: 'webhook', url: CALLBACK, secret: 'whsec_short' },
      })
    ).toBe(-32602)
    expect(
      await codes({ ...subscribeParams('task.created'), delivery: { mode: 'push', url: CALLBACK, secret: SECRET } })
    ).toBe(-32026)
    expect(await codes(subscribeParams('task.created', { project: f.other.id }))).toBe(-32024)
    expect(await codes(subscribeParams('task.created', { bogus: 1 }))).toBe(-32602)
    const noFeedbackScope = await mcpClient(
      (await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })).ctx
    )
    expect((await rpc(noFeedbackScope, 'events/subscribe', subscribeParams('feedback.created'))).error?.code).toBe(
      -32024
    )
    await noFeedbackScope.close()
    // A callback that does not echo the challenge: -32015 and nothing stored.
    events.setEventSenderForTests(async () => ({ status: 200, body: '{"challenge":"wrong"}' }))
    const failed = await rpc(client, 'events/subscribe', subscribeParams('feedback.created'))
    expect(failed.error).toMatchObject({ code: -32015, data: { reason: 'challenge_failed' } })
    installReceiver()
    const rows = await db
      .select()
      .from(oauthEventSubscription)
      .where(and(eq(oauthEventSubscription.userId, f.memberId), eq(oauthEventSubscription.name, 'feedback.created')))
    expect(rows).toHaveLength(0)
  })

  it('blocks callbacks that are not public https', async () => {
    events.setCallbackCheckForTests(null)
    for (const url of [
      'http://receiver.example.test/cb',
      'https://127.0.0.1/cb',
      'https://localhost/cb',
      'https://[::1]/cb',
      'https://10.1.2.3/cb',
      'https://169.254.169.254/latest',
      'https://user:pass@receiver.example.test/cb',
    ]) {
      const { error } = await rpc(client, 'events/subscribe', {
        name: 'task.created',
        arguments: {},
        delivery: { mode: 'webhook', url, secret: SECRET },
      })
      expect(error?.code, url).toBe(-32602)
    }
    installReceiver()
  })

  it('delivers a signed summary of a new customer message, without its text', async () => {
    await db.insert(support.conversationMessage).values({
      id: randomUUID(),
      conversationId: ids.conv,
      kind: 'incoming',
      body: 'My card number is 4242 4242 4242 4242',
      senderKind: 'contact',
      senderContactId: ids.contact,
      deliveryStatus: 'delivered',
    })
    const result = await runMcpEvents()
    expect(result.delivered).toBeGreaterThanOrEqual(1)
    const [delivery] = deliveriesOf('inbox.message.received')
    expect(delivery!.url).toBe(CALLBACK)
    expect(delivery!.json.data).toMatchObject({
      conversationId: ids.conv,
      subject: 'Broken checkout',
      senderName: 'Customer Carla',
      project: { id: f.proj.id },
    })
    expect(delivery!.body).not.toContain('4242')
    expect(delivery!.json).toMatchObject({ eventId: delivery!.headers['webhook-id'], cursor: null })
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        id: delivery!.headers['webhook-id']!,
        timestamp: delivery!.headers['webhook-timestamp']!,
        body: delivery!.body,
        header: delivery!.headers['webhook-signature']!,
      })
    ).toBe(true)
    // Not delivered twice.
    received = []
    await runMcpEvents()
    expect(deliveriesOf('inbox.message.received')).toHaveLength(0)
  })

  it('retries with backoff, stops on 410, and gives up after the last attempt', async () => {
    await rpc(client, 'events/subscribe', subscribeParams('feedback.created'))
    received = []
    answer = () => ({ status: 503 })
    const feedbackId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: feedbackId, projectId: f.proj.id, productId: f.productIds.proj, title: 'Dark mode' })
    await runMcpEvents()
    const [row] = await db
      .select()
      .from(oauthEventDelivery)
      .where(eq(oauthEventDelivery.sourceKey, `feedback:${feedbackId}`))
    expect(row).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 503 })
    expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000)
    // Due again: now the receiver accepts it.
    await db
      .update(oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(oauthEventDelivery.id, row!.id))
    answer = () => ({ status: 202 })
    await runMcpEvents()
    const [done] = await db.select().from(oauthEventDelivery).where(eq(oauthEventDelivery.id, row!.id))
    expect(done).toMatchObject({ status: 'delivered', attempts: 2 })
    const sent = deliveriesOf('feedback.created')
    expect(new Set(sent.map((d) => d.headers['webhook-id']))).toEqual(new Set([row!.id]))

    const gone = randomUUID()
    answer = () => ({ status: 410 })
    await db.insert(feedback).values({ id: gone, projectId: f.proj.id, productId: f.productIds.proj, title: 'Stale' })
    await runMcpEvents()
    const [dropped] = await db
      .select()
      .from(oauthEventDelivery)
      .where(eq(oauthEventDelivery.sourceKey, `feedback:${gone}`))
    expect(dropped).toMatchObject({ status: 'dropped', lastStatus: 410 })

    const failing = randomUUID()
    answer = () => ({ status: 500 })
    await db
      .insert(feedback)
      .values({ id: failing, projectId: f.proj.id, productId: f.productIds.proj, title: 'Flaky' })
    for (let i = 0; i < 5; i++) {
      await db
        .update(oauthEventDelivery)
        .set({ nextAttemptAt: new Date(0) })
        .where(eq(oauthEventDelivery.sourceKey, `feedback:${failing}`))
      await runMcpEvents()
    }
    const [failed] = await db
      .select()
      .from(oauthEventDelivery)
      .where(eq(oauthEventDelivery.sourceKey, `feedback:${failing}`))
    expect(failed).toMatchObject({ status: 'failed', attempts: 5 })
  })

  it('task events: created, assigned to me, commented on what I follow, due soon', async () => {
    for (const name of ['task.created', 'task.assigned', 'task.commented', 'task.due_soon']) {
      expect((await rpc(client, 'events/subscribe', subscribeParams(name))).error).toBeUndefined()
    }
    received = []
    const today = new Date().toISOString().slice(0, 10)
    const created = await createTask(f.proj, f.ownerId, { title: 'Ship it', assigneeIds: [f.memberId], dueDate: today })
    await createTask(f.other, f.ownerId, { title: 'Elsewhere', assigneeIds: [f.memberId] })
    await createTaskComment(f.proj.id, created.id, f.ownerId, { body: 'Ping' })
    await runMcpEvents()
    expect(deliveriesOf('task.created').map((d) => d.json.data.task.title)).toEqual(['Ship it'])
    expect(deliveriesOf('task.assigned').map((d) => d.json.data.task.key)).toEqual([created.key])
    expect(deliveriesOf('task.commented')).toHaveLength(1)
    expect(deliveriesOf('task.commented')[0]!.body).not.toContain('Ping')
    expect(deliveriesOf('task.due_soon').map((d) => d.json.data.task.key)).toEqual([created.key])
    // Own actions are not news.
    received = []
    await createTask(f.proj, f.memberId, { title: 'Mine', assigneeIds: [f.memberId] })
    await runMcpEvents()
    expect(deliveriesOf('task.created')).toHaveLength(0)
    expect(deliveriesOf('task.assigned')).toHaveLength(0)
  })

  it('inbox.conversation.assigned fires for the new assignee', async () => {
    await rpc(client, 'events/subscribe', subscribeParams('inbox.conversation.assigned'))
    received = []
    await db.transaction((tx) =>
      recordConversationActivity(
        tx as never,
        ids.conv,
        [{ field: 'assigneeUserId', from: null, to: f.memberId }],
        f.ownerId
      )
    )
    await runMcpEvents()
    expect(deliveriesOf('inbox.conversation.assigned').map((d) => d.json.data.conversationId)).toEqual([ids.conv])
  })

  it('stops delivering when access is lost or the connection is revoked; unsubscribe is idempotent', async () => {
    // Lost access: the project becomes restricted.
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    received = []
    await db
      .insert(feedback)
      .values({ id: randomUUID(), projectId: f.proj.id, productId: f.productIds.proj, title: 'Hidden' })
    await runMcpEvents()
    expect(deliveriesOf('feedback.created')).toHaveLength(0)
    await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))

    // Unsubscribe twice: both fine, and nothing more arrives.
    expect((await rpc(client, 'events/unsubscribe', subscribeParams('feedback.created'))).result).toEqual({})
    expect((await rpc(client, 'events/unsubscribe', subscribeParams('feedback.created'))).result).toEqual({})
    await db
      .insert(feedback)
      .values({ id: randomUUID(), projectId: f.proj.id, productId: f.productIds.proj, title: 'After' })
    await runMcpEvents()
    expect(deliveriesOf('feedback.created')).toHaveLength(0)

    // Revoked connection: queued events are dropped and the subscriptions end.
    await db.insert(support.conversationMessage).values({
      id: randomUUID(),
      conversationId: ids.conv,
      kind: 'incoming',
      body: 'Hello again',
      senderKind: 'contact',
      senderContactId: ids.contact,
      deliveryStatus: 'delivered',
    })
    await revokeConnectedApp(f.memberId, ctx.grant.id)
    received = []
    await runMcpEvents()
    expect(deliveriesOf('inbox.message.received')).toHaveLength(0)
    const subs = await db.select().from(oauthEventSubscription).where(eq(oauthEventSubscription.grantId, ctx.grant.id))
    expect(subs.length).toBeGreaterThan(0)
    expect(subs.every((s) => !s.active)).toBe(true)
    // Unsubscribed ones keep their row (and generation) as `unsubscribed`; the rest were ended by the revoke.
    expect(
      subs.every(
        (s) => s.disabledReason === 'revoked' || (s.name === 'feedback.created' && s.disabledReason === 'unsubscribed')
      )
    ).toBe(true)
    expect((await rpc(client, 'events/subscribe', subscribeParams('task.created'))).error?.code).toBe(-32024)
  })
})
