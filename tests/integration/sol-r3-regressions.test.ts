/**
 * Regressions for the third security review of the dot connection: deterministic races for the blockers.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConnectionContext } from '../../server/mcp/connection/context'

vi.mock('../../server/utils/outbound-delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runOutboundDeliveryWorker: vi.fn(async () => undefined),
}))
const triggerAutomationEvent = vi.hoisted(() => vi.fn(async (_input: unknown) => undefined))
vi.mock('../../server/utils/automation-engine', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  triggerAutomationEvent,
}))

const { db } = await import('../../server/database/drizzle')
const { feedback, product, project } = await import('../../server/database/schema/feedback')
const { member } = await import('../../server/database/schema/auth')
const schema = await import('../../server/database/schema/oauth')
const support = await import('../../server/database/schema/support')
const { task, taskCounter, taskProjectSettings } = await import('../../server/database/schema/tasks')
const { runConnectionTool } = await import('../../server/mcp/connection/server')
const { connectionTools } = await import('../../server/mcp/connection/tools')
const { encodeCursor, setFeedSettleMsForTests } = await import('../../server/mcp/connection/changes')
const flow = await import('../../server/services/oauth/flow')
const events = await import('../../server/services/mcp-events/subscriptions')
const { runMcpEvents, deliverMcpEvents } = await import('../../server/services/mcp-events/dispatch')
const handoff = await import('../../server/services/agent-handoff')
const { createTask } = await import('../../server/services/tasks/tasks')
const { lockTaskSpaces, projectSpace } = await import('../../server/services/tasks/space')
const { transferToPersonal } = await import('../../server/services/tasks/transfer')
const { taskFixture, settleBlockedBehind } = await import('./task-fixtures')
const { cleanupClients, connect } = await import('./oauth-helpers')

const f = taskFixture('sol_r3')
const ids = {
  inbox: `sol_r3_inbox_${randomUUID()}`,
  contact: `sol_r3_contact_${randomUUID()}`,
  conv: `sol_r3_conv_${randomUUID()}`,
}
const ALL = ['feedback:read', 'tasks:read', 'tasks:write', 'agents:handoff', 'inbox:read', 'inbox:draft', 'inbox:send']
const SECRET = `whsec_${randomBytes(32).toString('base64')}`

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const { z } = await import('zod')
  const result = await runConnectionTool(tool, ctx, z.object(tool.inputSchema).parse(args))
  return { isError: Boolean(result.isError), body: JSON.parse((result.content[0] as { text: string }).text) }
}

function receiver(path: string, onEvent?: () => Promise<void>) {
  const got: Array<{ name: string; data: Record<string, unknown> }> = []
  events.setCallbackCheckForTests(async (raw) => String(raw))
  events.setEventSenderForTests(async (url, init) => {
    const parsed = JSON.parse(init.body) as {
      type?: string
      challenge?: string
      name: string
      data: Record<string, unknown>
    }
    if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    if (url.endsWith(path)) {
      got.push(parsed)
      await onEvent?.()
    }
    return { status: 200, body: '' }
  })
  return got
}

async function incoming(body: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID()
  await db.insert(support.conversationMessage).values({
    id,
    conversationId: ids.conv,
    kind: 'incoming',
    body,
    senderKind: 'contact',
    senderContactId: ids.contact,
    channelMessageId: `<${id}@example.org>`,
    deliveryStatus: 'delivered',
    ...extra,
  })
  return id
}

const subscribeTo = (ctx: ConnectionContext, name: string, path: string) =>
  events.subscribe(ctx, {
    name,
    arguments: {},
    delivery: { mode: 'webhook', url: `https://receiver.example.test${path}`, secret: SECRET },
  })

describe('security review round 3 regressions (real Postgres)', () => {
  beforeAll(async () => {
    setFeedSettleMsForTests(0)
    await f.setup()
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true, supportEnabled: true, feedbackEnabled: true } })
      .where(inArray(project.id, [f.proj.id, f.other.id]))
    await db.insert(support.supportInbox).values({
      id: ids.inbox,
      projectId: f.proj.id,
      name: 'Support',
      slug: `r3-${randomUUID().slice(0, 8)}`,
      emailAddress: `support-${randomUUID()}@example.com`,
    })
    await db
      .insert(support.supportInboxMember)
      .values({ id: randomUUID(), inboxId: ids.inbox, userId: f.memberId, role: 'agent' })
    await db
      .insert(support.contact)
      .values({ id: ids.contact, projectId: f.proj.id, name: 'Cust', email: 'old@example.org' })
    await db.insert(support.conversation).values({
      id: ids.conv,
      inboxId: ids.inbox,
      projectId: f.proj.id,
      contactId: ids.contact,
      displayId: 1,
      subject: 'Order',
      status: 'open',
    })
    await incoming('Hello')
  })

  afterEach(() => {
    events.setEventSenderForTests(null)
    events.setCallbackCheckForTests(null)
    handoff.setHandoffSenderForTests(null)
    delete process.env.AGENT_WEBHOOK_ALLOW_PRIVATE
  })

  afterAll(async () => {
    setFeedSettleMsForTests(null)
    await db.delete(task).where(inArray(task.projectId, [f.proj.id, f.other.id]))
    await db.delete(task).where(inArray(task.ownerUserId, [f.memberId, f.ownerId]))
    await db.delete(support.conversation).where(eq(support.conversation.projectId, f.proj.id))
    await db.delete(support.supportInbox).where(eq(support.supportInbox.projectId, f.proj.id))
    await db.delete(schema.agentWebhook).where(eq(schema.agentWebhook.organizationId, f.orgId))
    await f.teardown()
    await cleanupClients()
  })

  it('1: a grant widened during the challenge ends the subscribe (and a snapshot never exceeds the token)', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { challenge?: string }
      await flow.updateConnectedApp(f.memberId, ctx.grant.id, {
        scopes: ['feedback:read'],
        projectIds: [f.proj.id, f.other.id],
        includePersonal: false,
      })
      return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    })
    await expect(subscribeTo(ctx, 'feedback.created', '/r3-1')).rejects.toMatchObject({
      code: -32024,
      data: { reason: 'token_renewed' },
    })
    expect(
      await db
        .select()
        .from(schema.oauthEventSubscription)
        .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    ).toHaveLength(0)
  })

  it('2: a disconnect while the worker is about to send stops the POST', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let got = receiver('/r3-2')
    await subscribeTo(ctx, 'inbox.message.received', '/r3-2')
    await runMcpEvents()
    await events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      got.push(parsed as never)
      return { status: 500, body: '' }
    })
    await incoming('Queue me')
    await runMcpEvents()
    got.length = 0
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    // The sender records into a fresh list: any POST after the disconnect lands in `got`.
    got = receiver('/r3-2')
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(
          sql`select 1 from ${schema.oauthEventSubscription} where ${schema.oauthEventSubscription.id} = ${sub!.id} for update`
        )
        await tx.update(schema.oauthGrant).set({ revokedAt: new Date() }).where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => deliverMcpEvents()
    )
    expect(outcome.status).toBe('fulfilled')
    expect(got).toHaveLength(0)
  })

  it('3: a contact email changed while the reply waits for its lock stops the reply', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-outgoing:${ctx.grant.id}`}, 0))`)
        await tx.update(support.contact).set({ email: 'new@example.org' }).where(eq(support.contact.id, ids.contact))
      },
      () => call(ctx, 'send_reply', { id: ids.conv, body: 'To whom?' })
    )
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.body.error.code).toBe('CONVERSATION_CHANGED')
    const sent = await db
      .select()
      .from(support.conversationMessage)
      .where(
        and(eq(support.conversationMessage.conversationId, ids.conv), eq(support.conversationMessage.body, 'To whom?'))
      )
    expect(sent).toHaveLength(0)
    // Retrying with the current state works, to the new address.
    const retry = await call(ctx, 'send_reply', { id: ids.conv, body: 'Now to the new address' })
    expect(retry.isError, JSON.stringify(retry.body)).toBe(false)
    const [delivery] = await db
      .select()
      .from(support.supportOutboundDelivery)
      .where(eq(support.supportOutboundDelivery.messageId, retry.body.messageId))
    expect(delivery!.payload.to).toBe('new@example.org')
  })

  it('4: unsubscribe and subscribe again never sends the earlier activation queued events', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let status = 500
    const got: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; eventId?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (url.endsWith('/r3-4')) got.push(parsed.eventId!)
      return { status, body: '' }
    })
    await subscribeTo(ctx, 'inbox.message.received', '/r3-4')
    await runMcpEvents()
    await incoming('Old activation')
    await runMcpEvents()
    await events.unsubscribe(ctx, {
      name: 'inbox.message.received',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r3-4' },
    })
    await subscribeTo(ctx, 'inbox.message.received', '/r3-4')
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    expect(sub!.generation).toBeGreaterThan(1)
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    status = 200
    got.length = 0
    await deliverMcpEvents()
    expect(got).toHaveLength(0)
  })

  it('5: inbox_changes refuses cursors of older versions or other feeds, and a first call skips history', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read', 'tasks:read'], projectIds: [f.proj.id] })
    const v2 = Buffer.from(JSON.stringify({ v: 2, t: Date.now(), id: '' })).toString('base64url')
    expect((await call(ctx, 'inbox_changes', { cursor: v2 })).body.error.code).toBe('INVALID_CURSOR')
    const tasksCursor = encodeCursor({ t: Date.now(), id: '' }, 'tasks')
    expect((await call(ctx, 'inbox_changes', { cursor: tasksCursor })).body.error.code).toBe('INVALID_CURSOR')
    // A message from long ago stamped with the migration's time (like every row from before ingested_at existed).
    const stamp = new Date(Date.now() - 60 * 60_000)
    await incoming('Ancient history', {
      createdAt: new Date(Date.now() - 30 * 24 * 3600_000),
      ingestedAt: stamp,
      ingestedBackfill: true,
    })
    const first = await call(ctx, 'inbox_changes', {})
    expect(JSON.stringify(first.body)).not.toContain('Ancient history')
  })

  it('7: a handoff waiting on its lock stops when Tasks is switched off', async () => {
    await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/r3' })
    let calls = 0
    handoff.setHandoffSenderForTests(async () => {
      calls++
      return { status: 202 }
    })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Tasks off soon' })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`agent-handoff:task:${target.id}`}, 0))`)
        await tx
          .update(project)
          .set({ settings: { supportEnabled: true, feedbackEnabled: true } })
          .where(eq(project.id, f.proj.id))
      },
      () => call(ctx, 'hand_off_to_agent', { key: target.key })
    )
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(calls).toBe(0)
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true, supportEnabled: true, feedbackEnabled: true } })
      .where(eq(project.id, f.proj.id))
  })

  it('8: a suggested reply runs no automation rules', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    triggerAutomationEvent.mockClear()
    const result = await call(ctx, 'suggest_reply', { id: ids.conv, body: 'Maybe say this' })
    expect(result.isError, JSON.stringify(result.body)).toBe(false)
    expect(triggerAutomationEvent).not.toHaveBeenCalled()
  })

  it('9: a project key that now points at the user personal task resolves when Personal is shared', async () => {
    const moved = await createTask(f.proj, f.memberId, { title: 'Going personal' })
    await transferToPersonal(f.proj.id, moved.id, { id: f.memberId, canManage: true })
    const shared = (
      await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id], includePersonal: true })
    ).ctx
    const got = await call(shared, 'get_task', { key: moved.key })
    expect(got.isError, JSON.stringify(got.body)).toBe(false)
    expect(got.body.title).toBe('Going personal')
    const notShared = (await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })).ctx
    expect((await call(notShared, 'get_task', { key: moved.key })).body.error.code).toBe('TASK_NOT_FOUND')
  })

  it('10: an http webhook saved under AGENT_WEBHOOK_ALLOW_PRIVATE stops once the opt-in is gone', async () => {
    process.env.AGENT_WEBHOOK_ALLOW_PRIVATE = 'true'
    await handoff.saveAgentWebhook(f.orgId, f.ownerId, { url: 'http://agent.example.test/plain' })
    delete process.env.AGENT_WEBHOOK_ALLOW_PRIVATE
    let calls = 0
    handoff.setHandoffSenderForTests(async () => {
      calls++
      return { status: 202 }
    })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Plaintext' })
    const result = await call(ctx, 'hand_off_to_agent', { key: target.key })
    expect(result.body.error.code).toBe('DELIVERY_FAILED')
    expect(calls).toBe(0)
  })

  it('r4-1: a project removed while the worker waits at its final check stops the POST', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id, f.other.id] })
    let status = 500
    const got: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; eventId?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (url.endsWith('/r4-1')) got.push(parsed.eventId!)
      return { status, body: '' }
    })
    await subscribeTo(ctx, 'inbox.message.received', '/r4-1')
    await runMcpEvents()
    await incoming('Narrowed away')
    await runMcpEvents()
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    status = 200
    got.length = 0
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx
          .update(schema.oauthGrant)
          .set({ projectIds: [f.other.id] })
          .where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => deliverMcpEvents()
    )
    expect(outcome.status).toBe('fulfilled')
    expect(got).toHaveLength(0)
  })

  it('r4-2: a CC removed or a sender address changed while the reply waits stops the reply', async () => {
    const ccId = `sol_r3_cc_${randomUUID()}`
    await db.insert(support.contact).values({ id: ccId, projectId: f.proj.id, name: 'CC', email: 'cc@example.org' })
    const participantId = randomUUID()
    await db
      .insert(support.conversationParticipant)
      .values({ id: participantId, conversationId: ids.conv, contactId: ccId, role: 'cc' })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const removed = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-outgoing:${ctx.grant.id}`}, 0))`)
        await tx.delete(support.conversationParticipant).where(eq(support.conversationParticipant.id, participantId))
      },
      () => call(ctx, 'send_reply', { id: ids.conv, body: 'CC race' })
    )
    expect((removed as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.body.error.code).toBe(
      'CONVERSATION_CHANGED'
    )
    const sender = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-outgoing:${ctx.grant.id}`}, 0))`)
        await tx
          .update(support.supportInbox)
          .set({ emailAddress: `moved-${randomUUID()}@example.com` })
          .where(eq(support.supportInbox.id, ids.inbox))
      },
      () => call(ctx, 'send_reply', { id: ids.conv, body: 'Sender race' })
    )
    expect((sender as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.body.error.code).toBe(
      'CONVERSATION_CHANGED'
    )
  })

  it('r4-3: revoking only the access token while a reply waits stops the reply', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-outgoing:${ctx.grant.id}`}, 0))`)
        await tx.update(schema.oauthToken).set({ revokedAt: new Date() }).where(eq(schema.oauthToken.id, ctx.tokenId!))
      },
      () => call(ctx, 'send_reply', { id: ids.conv, body: 'Token race' })
    )
    expect((outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.body.error.code).toBe(
      'TOKEN_RENEWED'
    )
  })

  it('r4-4: removing a project trims subscriptions, and adding it back does not restore them', async () => {
    const { ctx } = await connect(f.memberId, {
      scopes: ['inbox:read', 'feedback:read'],
      projectIds: [f.proj.id, f.other.id],
    })
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { challenge?: string }
      return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    })
    await subscribeTo(ctx, 'feedback.created', '/r4-4')
    await flow.updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: ['inbox:read', 'feedback:read'],
      projectIds: [f.proj.id],
      includePersonal: false,
    })
    await flow.updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: ['inbox:read', 'feedback:read'],
      projectIds: [f.proj.id, f.other.id],
      includePersonal: false,
    })
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(
        and(
          eq(schema.oauthEventSubscription.grantId, ctx.grant.id),
          eq(schema.oauthEventSubscription.name, 'feedback.created')
        )
      )
    expect(sub!.projectIds).toEqual([f.proj.id])
    // Removing the scope ends the subscription.
    await flow.updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: ['inbox:read'],
      projectIds: [f.proj.id],
      includePersonal: false,
    })
    const [ended] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.id, sub!.id))
    expect(ended).toMatchObject({ active: false, disabledReason: 'scope_removed' })
  })

  it('r4-5: rows stamped with the migration time never appear on later pages of a fresh feed', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    const stamp = new Date(Date.now() - 60 * 60_000 + 7)
    await incoming('Recent at migration', {
      id: `aaaa-${randomUUID()}`,
      ingestedAt: stamp,
      ingestedBackfill: true,
      createdAt: new Date(Date.now() - 2 * 3600_000),
    })
    await incoming('Ancient at migration', {
      id: `zzzz-${randomUUID()}`,
      ingestedAt: stamp,
      ingestedBackfill: true,
      createdAt: new Date(Date.now() - 90 * 24 * 3600_000),
    })
    let cursor: string | undefined
    const seen: string[] = []
    for (let i = 0; i < 30; i++) {
      const page = await call(ctx, 'inbox_changes', { ...(cursor ? { cursor } : {}), limit: 1 })
      seen.push(...page.body.changes.map((c: { untrustedExcerpt: string }) => c.untrustedExcerpt))
      cursor = page.body.nextCursor
      if (!page.body.hasMore) break
    }
    expect(seen).toContain('Recent at migration')
    expect(seen).not.toContain('Ancient at migration')
  })

  it('r5-a: a refreshed secret signs the next delivery (keys come from the row locked at the final check)', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let status = 500
    const got: Array<{ body: string; headers: Record<string, string> }> = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (url.endsWith('/r5-a')) got.push(init)
      return { status, body: '' }
    })
    await subscribeTo(ctx, 'inbox.message.received', '/r5-a')
    await runMcpEvents()
    await incoming('Rotate me')
    await runMcpEvents()
    const fresh = `whsec_${randomBytes(32).toString('base64')}`
    await events.subscribe(ctx, {
      name: 'inbox.message.received',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r5-a', secret: fresh },
    })
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    status = 200
    got.length = 0
    await deliverMcpEvents()
    expect(got.length).toBeGreaterThan(0)
    const { verifyWebhookSignature } = await import('../../server/services/mcp-events/signing')
    const last = got[got.length - 1]!
    expect(
      verifyWebhookSignature({
        secret: fresh,
        id: last.headers['webhook-id']!,
        timestamp: last.headers['webhook-timestamp']!,
        body: last.body,
        header: last.headers['webhook-signature']!,
      })
    ).toBe(true)
  })

  it('r5-b: removing the person from the workspace while the worker waits stops the POST', async () => {
    const { member } = await import('../../server/database/schema/auth')
    const extraUser = `sol_r3_extra_${randomUUID()}`
    const { user } = await import('../../server/database/schema/auth')
    await db.insert(user).values({ id: extraUser, name: 'Extra', email: `${extraUser}@example.com` })
    const memberId = randomUUID()
    await db.insert(member).values({ id: memberId, organizationId: f.orgId, userId: extraUser, role: 'member' })
    await db
      .insert(support.supportInboxMember)
      .values({ id: randomUUID(), inboxId: ids.inbox, userId: extraUser, role: 'agent' })
    const { ctx } = await connect(extraUser, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let status = 500
    const got: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; eventId?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (url.endsWith('/r5-b')) got.push(parsed.eventId!)
      return { status, body: '' }
    })
    await subscribeTo(ctx, 'inbox.message.received', '/r5-b')
    await runMcpEvents()
    await incoming('Before removal')
    await runMcpEvents()
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    status = 200
    got.length = 0
    try {
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await tx.delete(member).where(eq(member.id, memberId))
        },
        () => deliverMcpEvents()
      )
      expect(outcome.status).toBe('fulfilled')
      expect(got).toHaveLength(0)
    } finally {
      await db.delete(user).where(eq(user.id, extraUser))
    }
  })
  // ---- Round 5 ----

  const subscriptionOf = async (ctx: ConnectionContext) =>
    (
      await db
        .select()
        .from(schema.oauthEventSubscription)
        .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    )[0]!

  const messagesWith = (body: string) =>
    db
      .select()
      .from(support.conversationMessage)
      .where(and(eq(support.conversationMessage.conversationId, ids.conv), eq(support.conversationMessage.body, body)))

  it('r5-1: a webhook switched off while the handoff resolves its target stops the POST', async () => {
    await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/r5-1' })
    let calls = 0
    handoff.setHandoffSenderForTests(async () => {
      calls++
      return { status: 202 }
    })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Webhook off soon' })
    try {
      // The reservation reads the webhook while the switch is uncommitted; the final check waits for it and sees it.
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await tx
            .update(schema.agentWebhook)
            .set({ enabled: false })
            .where(eq(schema.agentWebhook.organizationId, f.orgId))
        },
        () => call(ctx, 'hand_off_to_agent', { key: target.key })
      )
      const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
      expect(result.body.error.code).toBe('NO_WEBHOOK')
      expect(calls).toBe(0)
      const [logged] = await db.select().from(schema.agentHandoff).where(eq(schema.agentHandoff.taskId, target.id))
      expect(logged!.status).toBe('failed')
    } finally {
      await db.update(schema.agentWebhook).set({ enabled: true }).where(eq(schema.agentWebhook.organizationId, f.orgId))
    }
  })

  it('r5-2: removal from the inbox or a policy switch while a reply waits stops the reply', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const [membership] = await db
      .select()
      .from(support.supportInboxMember)
      .where(and(eq(support.supportInboxMember.inboxId, ids.inbox), eq(support.supportInboxMember.userId, f.memberId)))
    try {
      const removed = await settleBlockedBehind(
        async (tx) => {
          await tx.delete(support.supportInboxMember).where(eq(support.supportInboxMember.id, membership!.id))
        },
        () => call(ctx, 'send_reply', { id: ids.conv, body: 'Inbox race' })
      )
      expect((removed as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.isError).toBe(true)
      expect(await messagesWith('Inbox race')).toHaveLength(0)
    } finally {
      await db.insert(support.supportInboxMember).values(membership!).onConflictDoNothing()
    }
    const { oauthAppPolicy } = schema
    try {
      // The first override of the project (an insert): the send passed the early check, the final one sees it.
      const switched = await settleBlockedBehind(
        async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-app-policy:${f.orgId}`}, 0))`)
          await tx
            .insert(oauthAppPolicy)
            .values({ id: randomUUID(), organizationId: f.orgId, projectId: f.proj.id, allowInboxSend: false })
        },
        () => call(ctx, 'send_reply', { id: ids.conv, body: 'Policy race' })
      )
      expect((switched as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.body.error.code).toBe(
        'SEND_DISABLED'
      )
      expect(await messagesWith('Policy race')).toHaveLength(0)
    } finally {
      await db.delete(oauthAppPolicy).where(eq(oauthAppPolicy.organizationId, f.orgId))
    }
  })

  it('r5-3: removal from the inbox, or the conversation marked spam, while the worker waits stops the POST', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let got = receiver('/r5-3')
    await subscribeTo(ctx, 'inbox.message.received', '/r5-3')
    await runMcpEvents()
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    const queueOne = async (body: string) => {
      events.setEventSenderForTests(async () => ({ status: 500, body: '' }))
      await incoming(body)
      await runMcpEvents()
      // A fresh list for what is sent from here on: the assertions below read this one.
      got = receiver('/r5-3')
      await db
        .update(schema.oauthEventDelivery)
        .set({ nextAttemptAt: new Date(0) })
        .where(
          and(eq(schema.oauthEventDelivery.subscriptionId, sub!.id), eq(schema.oauthEventDelivery.status, 'pending'))
        )
    }
    const [membership] = await db
      .select()
      .from(support.supportInboxMember)
      .where(and(eq(support.supportInboxMember.inboxId, ids.inbox), eq(support.supportInboxMember.userId, f.memberId)))
    await queueOne('Before inbox removal')
    got.length = 0
    try {
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await tx.delete(support.supportInboxMember).where(eq(support.supportInboxMember.id, membership!.id))
        },
        () => deliverMcpEvents()
      )
      expect(outcome.status).toBe('fulfilled')
      expect(JSON.stringify(got)).not.toContain('Before inbox removal')
    } finally {
      await db.insert(support.supportInboxMember).values(membership!).onConflictDoNothing()
    }
    await queueOne('Before spam')
    const spamGot = receiver('/r5-3')
    try {
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await tx.update(support.conversation).set({ spamAt: new Date() }).where(eq(support.conversation.id, ids.conv))
        },
        () => deliverMcpEvents()
      )
      expect(outcome.status).toBe('fulfilled')
      expect(JSON.stringify(spamGot)).not.toContain('Before spam')
    } finally {
      await db.update(support.conversation).set({ spamAt: null }).where(eq(support.conversation.id, ids.conv))
    }
  })

  it('r5-4: a CC contact held by another writer answers busy at once instead of queueing behind it', async () => {
    const ccId = `sol_r3_cc5_${randomUUID()}`
    await db.insert(support.contact).values({ id: ccId, projectId: f.proj.id, name: 'CC5', email: 'cc5@example.org' })
    await db
      .insert(support.conversationParticipant)
      .values({ id: randomUUID(), conversationId: ids.conv, contactId: ccId, role: 'cc' })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from ${support.contact} where ${support.contact.id} = ${ccId} for update`)
      locked()
      await released
    })
    try {
      await isLocked
      const started = Date.now()
      const result = await call(ctx, 'send_reply', { id: ids.conv, body: 'Busy CC' })
      expect(result.body.error.code).toBe('CONVERSATION_BUSY')
      expect(Date.now() - started).toBeLessThan(3000)
    } finally {
      release()
      await holder
      await db.delete(support.conversationParticipant).where(eq(support.conversationParticipant.contactId, ccId))
      await db.delete(support.contact).where(eq(support.contact.id, ccId))
    }
    expect(await messagesWith('Busy CC')).toHaveLength(0)
  })

  it('r5-5: unsubscribe works without project access, and not with a token revoked while it waited', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    receiver('/r5-5')
    const subscribeProject = (path: string) =>
      events.subscribe(ctx, {
        name: 'inbox.message.received',
        arguments: { project: f.proj.id },
        delivery: { mode: 'webhook', url: `https://receiver.example.test${path}`, secret: SECRET },
      })
    const unsubscribeProject = (path: string) =>
      events.unsubscribe(ctx, {
        name: 'inbox.message.received',
        arguments: { project: f.proj.id },
        delivery: { mode: 'webhook', url: `https://receiver.example.test${path}` },
      })
    const subRow = async (id: string) =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    const { id: tokenRaceId } = await subscribeProject('/r5-5-token')
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(
          sql`select 1 from ${schema.oauthEventSubscription} where ${schema.oauthEventSubscription.id} = ${tokenRaceId} for update`
        )
        await tx.update(schema.oauthToken).set({ revokedAt: new Date() }).where(eq(schema.oauthToken.id, ctx.tokenId!))
      },
      () => unsubscribeProject('/r5-5-token')
    )
    expect(outcome.status).toBe('rejected')
    expect((await subRow(tokenRaceId)).active).toBe(true)

    const fresh = (await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })).ctx
    const { id } = await events.subscribe(fresh, {
      name: 'inbox.message.received',
      arguments: { project: f.proj.id },
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r5-5', secret: SECRET },
    })
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true, feedbackEnabled: true } })
      .where(eq(project.id, f.proj.id))
    try {
      await events.unsubscribe(fresh, {
        name: 'inbox.message.received',
        arguments: { project: f.proj.id },
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/r5-5' },
      })
      expect(await subRow(id)).toMatchObject({ active: false, disabledReason: 'unsubscribed' })
    } finally {
      await db
        .update(project)
        .set({ settings: { tasksEnabled: true, supportEnabled: true, feedbackEnabled: true } })
        .where(eq(project.id, f.proj.id))
    }
  })

  it('r5-7: a renewal that widens the snapshot starts a new generation', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id, f.other.id] })
    receiver('/r5-7')
    const renew = () =>
      events.subscribe(ctx, {
        name: 'feedback.created',
        arguments: {},
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/r5-7', secret: SECRET },
      })
    const { id } = await renew()
    const row = async () =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    const first = await row()
    expect([...first.projectIds].sort()).toEqual([f.proj.id, f.other.id].sort())
    // Same snapshot: the same generation.
    await renew()
    expect((await row()).generation).toBe(first.generation)
    // Trimmed (as when a project left the grant), then renewed with it back: a new generation from now.
    await db
      .update(schema.oauthEventSubscription)
      .set({ projectIds: [f.proj.id] })
      .where(eq(schema.oauthEventSubscription.id, id))
    await renew()
    const renewed = await row()
    expect(renewed.generation).toBe(first.generation + 1)
    expect(renewed.activeSince.getTime()).toBeGreaterThan(first.activeSince.getTime())
  })

  it('all projects: a project created later joins the subscription at its next renewal, as a new generation', async () => {
    const { ctx, tokens } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    receiver('/all-projects')
    const renew = (context: ConnectionContext) =>
      events.subscribe(context, {
        name: 'feedback.created',
        arguments: {},
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/all-projects', secret: SECRET },
      })
    const { id } = await renew(ctx)
    const row = async () =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    const first = await row()
    expect(first.projectIds).toEqual(expect.arrayContaining([f.proj.id, f.other.id]))
    const laterId = `sol_r3_later_${randomUUID().slice(0, 8)}`
    await db.insert(project).values({
      id: laterId,
      organizationId: f.orgId,
      name: 'Later',
      slug: `sol-r3-later-${laterId.slice(-8)}`,
      settings: { feedbackEnabled: true },
    })
    // The next request resolves the grant again, so the renewal sees the new project.
    const resolved = (await flow.resolveOAuthAccessToken(tokens.access_token))!
    const renewed = await renew({ ...ctx, grant: resolved.grant, tokenId: resolved.tokenId })
    expect(renewed.id).toBe(id)
    const after = await row()
    expect(after.projectIds).toContain(laterId)
    expect(after.generation).toBe(first.generation + 1)
  })

  it('r6-1: a task write waiting for the task lock stops when the app is disconnected meanwhile', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const created = await createTask(f.proj, f.ownerId, { title: 'r6-1 before' })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
        await tx.update(schema.oauthGrant).set({ revokedAt: new Date() }).where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => call(ctx, 'update_task', { key: created.key, project: f.proj.id, title: 'r6-1 after' })
    )
    expect(outcome.status).toBe('fulfilled')
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(result.body.error.code).toBe('REVOKED')
    const [row] = await db.select({ title: task.title }).from(task).where(eq(task.id, created.id))
    expect(row!.title).toBe('r6-1 before')
  })

  it('r6-1: a task from a conversation is not created when inbox access ends while it waits', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const [membership] = await db
      .select()
      .from(support.supportInboxMember)
      .where(and(eq(support.supportInboxMember.inboxId, ids.inbox), eq(support.supportInboxMember.userId, f.memberId)))
    try {
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await lockTaskSpaces(tx, [projectSpace(f.proj.id)])
          await tx.delete(support.supportInboxMember).where(eq(support.supportInboxMember.id, membership!.id))
        },
        () => call(ctx, 'create_task_from_conversation', { id: ids.conv, title: 'r6-1 linked' })
      )
      expect(outcome.status).toBe('fulfilled')
      expect((outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.isError).toBe(true)
      const made = await db
        .select({ id: task.id })
        .from(task)
        .where(and(eq(task.inboxConversationId, ids.conv), eq(task.title, 'r6-1 linked')))
      expect(made).toHaveLength(0)
    } finally {
      await db.insert(support.supportInboxMember).values(membership!).onConflictDoNothing()
    }
  })

  /** A project of the fixture's workspace (or `organizationId`) with Feedback on and one product. */
  async function extraProject(name: string, organizationId = f.orgId, slug?: string) {
    const id = `sol_r3_${name}_${randomUUID().slice(0, 8)}`
    const productId = randomUUID()
    await db.insert(project).values({
      id,
      organizationId,
      name,
      slug: slug ?? id.replaceAll('_', '-'),
      settings: { feedbackEnabled: true, tasksEnabled: true },
    })
    await db.insert(product).values({ id: productId, projectId: id, name: 'Main', slug: 'main' })
    return { id, productId }
  }

  it('r6-2: deleting a project while its event is about to be sent neither deadlocks nor sends', async () => {
    const doomed = await extraProject('doomed')
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [doomed.id] })
    const got = receiver('/r6-2')
    await subscribeTo(ctx, 'feedback.created', '/r6-2')
    await runMcpEvents()
    // Queue the event without delivering it: the receiver fails once, then the row is made due again.
    await events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      return { status: 500, body: '' }
    })
    await db
      .insert(feedback)
      .values({ id: randomUUID(), projectId: doomed.id, productId: doomed.productId, title: 'Doomed idea' })
    await runMcpEvents()
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, sub!.id))
    receiver('/r6-2')
    got.length = 0
    const outcome = await settleBlockedBehind(
      async (tx) => {
        // A project deletion: the project row first, then (below) the cascade over its feedback.
        await tx.execute(sql`select 1 from ${project} where ${project.id} = ${doomed.id} for update`)
      },
      () => deliverMcpEvents(),
      async (tx) => {
        await tx.delete(project).where(eq(project.id, doomed.id))
      }
    )
    expect(outcome.status, JSON.stringify(outcome)).toBe('fulfilled')
    // No deadlock victim on either side: the deletion went through and the worker dropped the event (item gone),
    // instead of losing its transaction to the deadlock detector.
    expect(await db.select({ id: project.id }).from(project).where(eq(project.id, doomed.id))).toHaveLength(0)
    expect((outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof deliverMcpEvents>>>).value).toMatchObject({
      delivered: 0,
      dropped: 1,
      retried: 0,
      failed: 0,
    })
    expect(got).toHaveLength(0)
  })

  it('r6-3: a project-filtered renewal ignores other new projects; a widening renewal at the cap needs no extra slot', async () => {
    const { ctx, tokens } = await connect(f.memberId, {
      scopes: ['feedback:read'],
      projectIds: [],
      allProjects: true,
    })
    receiver('/r6-3')
    const subscribeWith = (context: ConnectionContext, args: Record<string, unknown>) =>
      events.subscribe(context, {
        name: 'feedback.created',
        arguments: args,
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/r6-3', secret: SECRET },
      })
    const row = async (id: string) =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    const filtered = await subscribeWith(ctx, { project: f.proj.id })
    const everything = await subscribeWith(ctx, {})
    const before = await row(filtered.id)
    expect(before.projectIds).toEqual([f.proj.id])
    expect(before.includePersonal).toBe(false)
    // Fill the connection up to the cap with other active subscriptions.
    const all = await row(everything.id)
    const fillers = Array.from({ length: events.MAX_SUBSCRIPTIONS_PER_GRANT - 2 }, () => ({
      ...all,
      id: randomUUID(),
    }))
    await db.insert(schema.oauthEventSubscription).values(fillers)
    try {
      await extraProject('newcomer')
      const resolved = (await flow.resolveOAuthAccessToken(tokens.access_token))!
      const fresh = { ...ctx, grant: resolved.grant, tokenId: resolved.tokenId }
      await subscribeWith(fresh, { project: f.proj.id })
      expect((await row(filtered.id)).generation).toBe(before.generation)
      // The unfiltered one widens (new project): a new generation, in its own slot, at the cap.
      await subscribeWith(fresh, {})
      expect((await row(everything.id)).generation).toBe(all.generation + 1)
    } finally {
      await db.delete(schema.oauthEventSubscription).where(
        inArray(
          schema.oauthEventSubscription.id,
          fillers.map((filler) => filler.id)
        )
      )
    }
  })

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  /** Holds the member's workspace membership row so a final authorization waits for it after its token check. */
  const holdMembership = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
    await tx.execute(
      sql`select 1 from ${member} where ${member.organizationId} = ${f.orgId} and ${member.userId} = ${f.memberId} for update`
    )
  }

  it('r7-1: a task write whose token expires during the final lock waits is refused', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    await db
      .update(schema.oauthToken)
      .set({ expiresAt: new Date(Date.now() + 1500) })
      .where(eq(schema.oauthToken.id, ctx.tokenId!))
    const outcome = await settleBlockedBehind(
      holdMembership,
      () => call(ctx, 'create_task', { project: f.proj.id, title: 'r7-1 expired meanwhile' }),
      () => sleep(2000)
    )
    expect(outcome.status).toBe('fulfilled')
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(result.body.error.code).toBe('TOKEN_RENEWED')
    expect(await db.select({ id: task.id }).from(task).where(eq(task.title, 'r7-1 expired meanwhile'))).toHaveLength(0)
  })

  it('r7-1: an event whose subscription expires during the final lock waits is not sent', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    receiver('/r7-1')
    const { id } = await subscribeTo(ctx, 'feedback.created', '/r7-1')
    await runMcpEvents()
    await events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      return { status: 500, body: '' }
    })
    await db
      .insert(feedback)
      .values({ id: randomUUID(), projectId: f.proj.id, productId: f.productIds.proj, title: 'r7-1 late idea' })
    await runMcpEvents()
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.subscriptionId, id))
    await db
      .update(schema.oauthEventSubscription)
      .set({ refreshBefore: new Date(Date.now() + 1500) })
      .where(eq(schema.oauthEventSubscription.id, id))
    const sink = receiver('/r7-1')
    const outcome = await settleBlockedBehind(
      holdMembership,
      () => deliverMcpEvents(),
      () => sleep(2000)
    )
    expect(outcome.status).toBe('fulfilled')
    expect((outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof deliverMcpEvents>>>).value).toMatchObject({
      delivered: 0,
      dropped: 1,
    })
    expect(sink).toHaveLength(0)
  })

  it('r7-5: a task creation refused by the final check leaves no task settings (or key) behind', async () => {
    const fresh = await extraProject('keyless')
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [fresh.id] })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await lockTaskSpaces(tx, [projectSpace(fresh.id)])
        await tx.update(schema.oauthGrant).set({ revokedAt: new Date() }).where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => call(ctx, 'create_task', { project: fresh.id, title: 'r7-5 never' })
    )
    expect((outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value.body.error.code).toBe('REVOKED')
    expect(await db.select().from(taskProjectSettings).where(eq(taskProjectSettings.projectId, fresh.id))).toHaveLength(
      0
    )
  })

  it('r7-4: a project lost while a renewal waits for its subscription is not snapshotted', async () => {
    const fading = await extraProject('fading')
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    receiver('/r7-4')
    const { id } = await subscribeTo(ctx, 'feedback.created', '/r7-4')
    const row = async () =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    expect((await row()).projectIds).toContain(fading.id)
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(
          sql`select 1 from ${schema.oauthEventSubscription} where ${schema.oauthEventSubscription.id} = ${id} for update`
        )
        await tx.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fading.id))
      },
      () => subscribeTo(ctx, 'feedback.created', '/r7-4')
    )
    expect(outcome.status, JSON.stringify(outcome)).toBe('fulfilled')
    expect((await row()).projectIds).not.toContain(fading.id)
  })

  it('r8-1: a task write whose token expires while it waits after the guard (task counter) is rolled back', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    await createTask(f.proj, f.ownerId, { title: 'r8-1 counter exists' })
    await db
      .update(schema.oauthToken)
      .set({ expiresAt: new Date(Date.now() + 1500) })
      .where(eq(schema.oauthToken.id, ctx.tokenId!))
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select 1 from ${taskCounter} where ${taskCounter.projectId} = ${f.proj.id} for update`)
      },
      () => call(ctx, 'create_task', { project: f.proj.id, title: 'r8-1 expired at commit' }),
      () => sleep(2000)
    )
    expect(outcome.status).toBe('fulfilled')
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(result.body.error.code).toBe('TOKEN_RENEWED')
    expect(await db.select({ id: task.id }).from(task).where(eq(task.title, 'r8-1 expired at commit'))).toHaveLength(0)
  })

  it('r8-4: a renewal includes a workspace the user joined during its callback challenge, as a new generation', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    const joined = await extraProject('joined', f.otherOrgId)
    expect(ctx.grant.projectIds).not.toContain(joined.id)
    receiver('/r8-4')
    const { id } = await subscribeTo(ctx, 'feedback.created', '/r8-4')
    const row = async () =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!
    const first = await row()
    expect(first.projectIds).not.toContain(joined.id)
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') {
        await db
          .insert(member)
          .values({ id: randomUUID(), organizationId: f.otherOrgId, userId: f.memberId, role: 'member' })
          .onConflictDoNothing()
        return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      }
      return { status: 200, body: '' }
    })
    try {
      // The renewal is made with the same (earlier) token: its project list predates the new membership.
      await subscribeTo(ctx, 'feedback.created', '/r8-4')
      const renewed = await row()
      expect(renewed.projectIds).toContain(joined.id)
      expect(renewed.generation).toBe(first.generation + 1)
    } finally {
      await db.delete(member).where(and(eq(member.organizationId, f.otherOrgId), eq(member.userId, f.memberId)))
    }
  })

  it('r9-2: a new subscription whose token expires while its write waits is rolled back', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    receiver('/r9-2')
    await db
      .update(schema.oauthToken)
      .set({ expiresAt: new Date(Date.now() + 1500) })
      .where(eq(schema.oauthToken.id, ctx.tokenId!))
    const { user } = await import('../../server/database/schema/auth')
    const outcome = await settleBlockedBehind(
      async (tx) => {
        // The new row's user foreign key waits for this lock.
        await tx.execute(sql`select 1 from ${user} where ${user.id} = ${f.memberId} for update`)
      },
      () => subscribeTo(ctx, 'feedback.created', '/r9-2'),
      () => sleep(2000)
    )
    expect(outcome.status).toBe('rejected')
    expect((outcome as PromiseRejectedResult).reason).toMatchObject({ data: { reason: 'token_renewed' } })
    expect(
      await db
        .select()
        .from(schema.oauthEventSubscription)
        .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    ).toHaveLength(0)
  })

  it('r10-1: an Inbox note whose token expires while its write waits is rolled back', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    await db
      .update(schema.oauthToken)
      .set({ expiresAt: new Date(Date.now() + 1500) })
      .where(eq(schema.oauthToken.id, ctx.tokenId!))
    const { user } = await import('../../server/database/schema/auth')
    const outcome = await settleBlockedBehind(
      async (tx) => {
        // The message's sender foreign key waits for this lock, after the final authorization.
        await tx.execute(sql`select 1 from ${user} where ${user.id} = ${f.memberId} for update`)
      },
      () => call(ctx, 'suggest_reply', { id: ids.conv, body: 'r10-1 never saved' }),
      () => sleep(2000)
    )
    expect(outcome.status).toBe('fulfilled')
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(result.body.error.code).toBe('TOKEN_RENEWED')
    expect(
      await db
        .select({ id: support.conversationMessage.id })
        .from(support.conversationMessage)
        .where(eq(support.conversationMessage.body, 'r10-1 never saved'))
    ).toHaveLength(0)
  })

  it('r6-4: a project the user loses during the callback challenge is not snapshotted', async () => {
    const fleeting = await extraProject('fleeting')
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    expect(ctx.grant.projectIds).toContain(fleeting.id)
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string }
      if (parsed.type === 'verification') {
        await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, fleeting.id))
        return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      }
      return { status: 200, body: '' }
    })
    const { id } = await subscribeTo(ctx, 'feedback.created', '/r6-4')
    const [sub] = await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id))
    expect(sub!.projectIds).toContain(f.proj.id)
    expect(sub!.projectIds).not.toContain(fleeting.id)
  })

  it('r6-5: unsubscribing by a slug that names subscriptions in two workspaces must use the project id', async () => {
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: f.otherOrgId, userId: f.memberId, role: 'member' })
    const slug = `twin-${randomUUID().slice(0, 8)}`
    const here = await extraProject('twin_here', f.orgId, slug)
    const there = await extraProject('twin_there', f.otherOrgId, slug)
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [], allProjects: true })
    receiver('/r6-5')
    const params = (project: string) => ({
      name: 'feedback.created',
      arguments: { project },
      delivery: { mode: 'webhook' as const, url: 'https://receiver.example.test/r6-5', secret: SECRET },
    })
    const a = await events.subscribe(ctx, params(here.id))
    const b = await events.subscribe(ctx, params(there.id))
    await expect(events.unsubscribe(ctx, params(slug))).rejects.toMatchObject({ code: -32602 })
    await events.unsubscribe(ctx, params(here.id))
    const active = async (id: string) =>
      (await db.select().from(schema.oauthEventSubscription).where(eq(schema.oauthEventSubscription.id, id)))[0]!.active
    expect(await active(a.id)).toBe(false)
    expect(await active(b.id)).toBe(true)
  })

  it('r5-8: a fresh feed shows a recently stored message even when its own date is old', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    // Stored after the migration (not backfilled), so its old sender date does not hide it, whatever else is stored.
    await incoming('Delayed delivery', {
      createdAt: new Date(Date.now() - 40 * 24 * 3600_000),
      ingestedAt: new Date(Date.now() - 60_000),
    })
    let cursor: string | undefined
    const seen: string[] = []
    for (let i = 0; i < 50; i++) {
      const page = await call(ctx, 'inbox_changes', { ...(cursor ? { cursor } : {}), limit: 100 })
      seen.push(...page.body.changes.map((c: { untrustedExcerpt: string }) => c.untrustedExcerpt))
      cursor = page.body.nextCursor
      if (!page.body.hasMore) break
    }
    expect(seen).toContain('Delayed delivery')
  })

  it('r5-9: a finished saved sweep also sweeps from its end up to the watermark, in the same pass', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    receiver('/r5-9')
    await subscribeTo(ctx, 'inbox.message.received', '/r5-9')
    // Active for a while already, so a row from minutes ago is one it should get.
    await db
      .update(schema.oauthEventSubscription)
      .set({ activeSince: new Date(Date.now() - 30 * 60_000) })
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await runMcpEvents()
    const source = 'inbox.messages.v2'
    const position = new Date(Date.now() - 60_000)
    const end = new Date(Date.now() - 10 * 60_000)
    await db
      .update(schema.oauthEventWatermark)
      .set({
        position,
        ids: [''],
        sweep: { t: new Date(Date.now() - 20 * 60_000).toISOString(), id: '', end: end.toISOString(), endId: '' },
      })
      .where(eq(schema.oauthEventWatermark.source, source))
    // A row that commits late: behind the watermark, after the saved range's end and before the late window.
    const lateId = await incoming('Committed late', { ingestedAt: new Date(Date.now() - 5 * 60_000) })
    await runMcpEvents()
    const [mark] = await db
      .select()
      .from(schema.oauthEventWatermark)
      .where(eq(schema.oauthEventWatermark.source, source))
    // Everything up to the watermark was swept: nothing is left for a later pass.
    expect(mark!.sweep).toBeNull()
    const queued = await db
      .select()
      .from(schema.oauthEventDelivery)
      .where(
        and(
          eq(schema.oauthEventDelivery.subscriptionId, (await subscriptionOf(ctx)).id),
          sql`${schema.oauthEventDelivery.data}::text like ${`%${lateId}%`}`
        )
      )
    expect(queued).toHaveLength(1)
  })

  describe('#202 follow-ups', () => {
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
    const handoffsOf = (taskId: string) =>
      db.select().from(schema.agentHandoff).where(eq(schema.agentHandoff.taskId, taskId))

    it('a handoff reservation whose token expires while its insert waits is rolled back (no quota charged)', async () => {
      await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/202-1' })
      let calls = 0
      handoff.setHandoffSenderForTests(async () => {
        calls++
        return { status: 202 }
      })
      const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
      const target = await createTask(f.proj, f.ownerId, { title: '202-1 reservation' })
      await db
        .update(schema.oauthToken)
        .set({ expiresAt: new Date(Date.now() + 1500) })
        .where(eq(schema.oauthToken.id, ctx.tokenId!))
      const { user } = await import('../../server/database/schema/auth')
      const outcome = await settleBlockedBehind(
        async (tx) => {
          // The reservation's user foreign key waits for this lock.
          await tx.execute(sql`select 1 from ${user} where ${user.id} = ${f.memberId} for update`)
        },
        () => call(ctx, 'hand_off_to_agent', { key: target.key }),
        () => pause(2000)
      )
      const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
      expect(result.isError).toBe(true)
      expect(result.body.error.code).toBe('TOKEN_RENEWED')
      expect(calls).toBe(0)
      expect(await handoffsOf(target.id)).toHaveLength(0)
    })

    it('an unsubscribe whose token expires while its update waits is rolled back', async () => {
      const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
      receiver('/202-2')
      const { id } = await events.subscribe(ctx, {
        name: 'inbox.message.received',
        arguments: { project: f.proj.id },
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/202-2', secret: SECRET },
      })
      await db
        .update(schema.oauthToken)
        .set({ expiresAt: new Date(Date.now() + 1500) })
        .where(eq(schema.oauthToken.id, ctx.tokenId!))
      const outcome = await settleBlockedBehind(
        async (tx) => {
          // A table SHARE lock (as maintenance takes) lets the row locks through but holds the UPDATE.
          await tx.execute(sql`lock table ${schema.oauthEventSubscription} in share mode`)
        },
        () =>
          events.unsubscribe(ctx, {
            name: 'inbox.message.received',
            arguments: { project: f.proj.id },
            delivery: { mode: 'webhook', url: 'https://receiver.example.test/202-2' },
          }),
        () => pause(2000)
      )
      expect(outcome.status).toBe('rejected')
      expect((outcome as PromiseRejectedResult).reason).toMatchObject({ data: { reason: 'token_renewed' } })
      const [row] = await db
        .select()
        .from(schema.oauthEventSubscription)
        .where(eq(schema.oauthEventSubscription.id, id))
      expect(row!.active).toBe(true)
    })

    it('settling a handoff waits for a project deletion that started after the POST instead of deadlocking', async () => {
      await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/202-3' })
      const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
      const target = await createTask(f.proj, f.ownerId, { title: '202-3 settle' })
      let deletion: Promise<void> = Promise.resolve()
      handoff.setHandoffSenderForTests(async () => {
        // A project deletion starting while the POST is out: it gets the project once the send transaction ends, then
        // (cascading) the task, then the attempt. Rolled back, so nothing is really deleted.
        deletion = db
          .transaction(async (tx) => {
            const pidRow = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
            const pid = Number(pidRow.rows[0]!.pid)
            await tx.execute(sql`select 1 from ${project} where ${project.id} = ${f.proj.id} for update`)
            await tx.execute(sql`select 1 from ${task} where ${task.id} = ${target.id} for update`)
            const deadline = Date.now() + 5000
            for (;;) {
              const blocked = await db.execute<{ n: number }>(
                sql`select count(*)::int as n from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`
              )
              if ((blocked.rows[0]?.n ?? 0) > 0) break
              if (Date.now() > deadline) throw new Error('the settlement never waited for the deletion')
              await pause(20)
            }
            await tx.execute(
              sql`select 1 from ${schema.agentHandoff} where ${schema.agentHandoff.taskId} = ${target.id} for update`
            )
            tx.rollback()
          })
          .catch((error: unknown) => {
            if ((error as Error).message !== 'Rollback') throw error
          })
        return { status: 202 }
      })
      const result = await call(ctx, 'hand_off_to_agent', { key: target.key })
      await deletion
      expect(result.isError).toBeFalsy()
      expect((await handoffsOf(target.id)).map((row) => row.status)).toEqual(['delivered'])
    })
  })
})
