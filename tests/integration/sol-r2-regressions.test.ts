/**
 * Regressions for the second security review of the dot connection (plan, "Security review").
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConnectionContext } from '../../server/mcp/connection/context'

vi.mock('../../server/utils/outbound-delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runOutboundDeliveryWorker: vi.fn(async () => undefined),
}))

const { db } = await import('../../server/database/drizzle')
const { project } = await import('../../server/database/schema/feedback')
const schema = await import('../../server/database/schema/oauth')
const support = await import('../../server/database/schema/support')
const { task } = await import('../../server/database/schema/tasks')
const { runConnectionTool } = await import('../../server/mcp/connection/server')
const { connectionTools } = await import('../../server/mcp/connection/tools')
const { setFeedSettleMsForTests } = await import('../../server/mcp/connection/changes')
const { setCimdFetcherForTests } = await import('../../server/services/oauth/clients')
const flow = await import('../../server/services/oauth/flow')
const events = await import('../../server/services/mcp-events/subscriptions')
const { runMcpEvents, deliverMcpEvents } = await import('../../server/services/mcp-events/dispatch')
const handoff = await import('../../server/services/agent-handoff')
const { createTask, softDeleteTask } = await import('../../server/services/tasks/tasks')
const { taskFixture, settleBlockedBehind } = await import('./task-fixtures')
const { cleanupClients, connect, pkcePair, REDIRECT } = await import('./oauth-helpers')

const f = taskFixture('sol_r2')
const ids = {
  inbox: `sol_r2_inbox_${randomUUID()}`,
  contact: `sol_r2_contact_${randomUUID()}`,
  conv: `sol_r2_conv_${randomUUID()}`,
}
const ALL = ['feedback:read', 'tasks:read', 'tasks:write', 'agents:handoff', 'inbox:read', 'inbox:draft', 'inbox:send']
const SECRET = `whsec_${randomBytes(32).toString('base64')}`

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const { z } = await import('zod')
  const result = await runConnectionTool(tool, ctx, z.object(tool.inputSchema).parse(args))
  return { isError: Boolean(result.isError), body: JSON.parse((result.content[0] as { text: string }).text) }
}

/** A receiver that answers challenges and records events sent to `path`. */
function receiver(path: string, status = () => 200) {
  const got: Array<{
    name: string
    data: Record<string, unknown>
    secretOk?: boolean
    headers: Record<string, string>
  }> = []
  events.setCallbackCheckForTests(async (raw) => String(raw))
  events.setEventSenderForTests(async (url, init) => {
    const parsed = JSON.parse(init.body) as {
      type?: string
      challenge?: string
      name: string
      data: Record<string, unknown>
    }
    if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    if (url.endsWith(path)) got.push({ ...parsed, headers: init.headers })
    return { status: status(), body: '' }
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
    deliveryStatus: 'delivered',
    ...extra,
  })
  return id
}

describe('security review round 2 regressions (real Postgres)', () => {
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
      slug: `r2-${randomUUID().slice(0, 8)}`,
      emailAddress: `support-${randomUUID()}@example.com`,
    })
    await db
      .insert(support.supportInboxMember)
      .values({ id: randomUUID(), inboxId: ids.inbox, userId: f.memberId, role: 'agent' })
    await db
      .insert(support.contact)
      .values({ id: ids.contact, projectId: f.proj.id, name: 'Cust', email: 'c@example.org' })
    await db.insert(support.conversation).values({
      id: ids.conv,
      inboxId: ids.inbox,
      projectId: f.proj.id,
      contactId: ids.contact,
      displayId: 1,
      subject: 'Order',
      status: 'open',
    })
  })

  afterEach(() => {
    events.setEventSenderForTests(null)
    events.setCallbackCheckForTests(null)
    handoff.setHandoffSenderForTests(null)
    setCimdFetcherForTests(null)
  })

  afterAll(async () => {
    setFeedSettleMsForTests(null)
    await db.delete(task).where(inArray(task.projectId, [f.proj.id, f.other.id]))
    await db.delete(support.conversation).where(eq(support.conversation.projectId, f.proj.id))
    await db.delete(support.supportInbox).where(eq(support.supportInbox.projectId, f.proj.id))
    await db.delete(schema.agentWebhook).where(eq(schema.agentWebhook.organizationId, f.orgId))
    await f.teardown()
    await cleanupClients()
  })

  it('1: a sender-dated future message neither stalls events nor skips later mail in the feed', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    const got = receiver('/r2-1')
    await events.subscribe(ctx, {
      name: 'inbox.message.received',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r2-1', secret: SECRET },
    })
    await runMcpEvents()
    const start = (await call(ctx, 'inbox_changes', {})).body.nextCursor
    const future = await incoming('From the future', { createdAt: new Date('2099-01-01T00:00:00Z') })
    await runMcpEvents()
    const normal = await incoming('Now')
    await runMcpEvents()
    expect(got.map((e) => e.data.messageId)).toEqual(expect.arrayContaining([future, normal]))
    const feed = await call(ctx, 'inbox_changes', { cursor: start })
    expect(feed.body.changes.map((c: { untrustedExcerpt: string }) => c.untrustedExcerpt)).toEqual([
      'From the future',
      'Now',
    ])
  })

  it('3: a retried event whose task moved is dropped, even into another granted project', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id, f.other.id] })
    let status = 500
    const got = receiver('/r2-3', () => status)
    await events.subscribe(ctx, {
      name: 'task.assigned',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r2-3', secret: SECRET },
    })
    await runMcpEvents()
    const t = await createTask(f.proj, f.ownerId, { title: 'Original title', assigneeIds: [f.memberId] })
    await runMcpEvents()
    expect(got).toHaveLength(1)
    await db.update(task).set({ projectId: f.other.id, title: 'Renamed' }).where(eq(task.id, t.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.status, 'pending'))
    status = 200
    got.length = 0
    await deliverMcpEvents()
    expect(got).toHaveLength(0)
  })

  it('4: a handoff waiting on its lock stops when the connection is revoked meanwhile', async () => {
    await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/r2' })
    let calls = 0
    handoff.setHandoffSenderForTests(async () => {
      calls++
      return { status: 202 }
    })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Wait for me' })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`agent-handoff:task:${target.id}`}, 0))`)
        await tx.update(schema.oauthGrant).set({ revokedAt: new Date() }).where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => call(ctx, 'hand_off_to_agent', { key: target.key })
    )
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.body.error.code).toBe('REVOKED')
    expect(calls).toBe(0)
  })

  it('5: an inbox member who lost the project cannot reply or draft', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    await db.update(project).set({ accessMode: 'restricted' }).where(eq(project.id, f.proj.id))
    try {
      for (const tool of ['send_reply', 'suggest_reply']) {
        const result = await call(ctx, tool, { id: ids.conv, body: 'Nope' })
        expect(result.isError, tool).toBe(true)
      }
      const written = await db
        .select()
        .from(support.conversationMessage)
        .where(
          and(eq(support.conversationMessage.conversationId, ids.conv), eq(support.conversationMessage.body, 'Nope'))
        )
      expect(written).toHaveLength(0)
    } finally {
      await db.update(project).set({ accessMode: 'workspace' }).where(eq(project.id, f.proj.id))
    }
  })

  it('6: deliveries queued for an earlier activation are never sent under a new one', async () => {
    const first = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    let status = 500
    const got = receiver('/r2-6', () => status)
    const params = {
      name: 'inbox.message.received',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r2-6', secret: SECRET },
    }
    await events.subscribe(first.ctx, params)
    await runMcpEvents()
    await incoming('Queued under the first grant')
    await runMcpEvents()
    // Precondition: the event is queued (pending) for the first grant's subscription.
    const [firstSub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, first.ctx.grant.id))
    const queued = await db
      .select()
      .from(schema.oauthEventDelivery)
      .where(
        and(eq(schema.oauthEventDelivery.subscriptionId, firstSub!.id), eq(schema.oauthEventDelivery.status, 'pending'))
      )
    expect(queued.length).toBeGreaterThan(0)
    // Reconnect (same app, same URL): the first grant is replaced; subscribe again with a new secret.
    const second = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] }, first.clientId)
    const newSecret = `whsec_${randomBytes(32).toString('base64')}`
    await events.subscribe(second.ctx, { ...params, delivery: { ...params.delivery, secret: newSecret } })
    const [sub] = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, second.ctx.grant.id))
    expect(sub!.generation).toBeGreaterThan(1)
    expect(sub!.encryptedPreviousSecret).toBeNull()
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.status, 'pending'))
    status = 200
    got.length = 0
    await deliverMcpEvents()
    expect(got.filter((e) => e.data.subject === 'Order')).toHaveLength(0)
  })

  it('7: a subscribe whose grant is revoked during the challenge stores nothing', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [f.proj.id] })
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { challenge?: string }
      await flow.revokeConnectedApp(f.memberId, ctx.grant.id)
      return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
    })
    await expect(
      events.subscribe(ctx, {
        name: 'inbox.message.received',
        arguments: {},
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/r2-7', secret: SECRET },
      })
    ).rejects.toMatchObject({ code: -32024 })
    const rows = await db
      .select()
      .from(schema.oauthEventSubscription)
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    expect(rows).toHaveLength(0)
  })

  it('11: Deny never sends the browser to a host removed from OAUTH_REDIRECT_HOSTS; approval fails closed on stale CIMD', async () => {
    const clientId = (await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })).clientId
    const outcome = await flow.startAuthorization({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: pkcePair().challenge,
      code_challenge_method: 'S256',
      state: 'secret-state',
    })
    process.env.OAUTH_REDIRECT_HOSTS = 'claude.ai'
    try {
      const url = await flow.denyAuthorization((outcome as { requestId: string }).requestId, f.memberId)
      expect(url).toBe('/oauth/consent?error=invalid_request')
    } finally {
      delete process.env.OAUTH_REDIRECT_HOSTS
    }

    const cimd = `https://client.example/r2/${randomUUID()}.json`
    setCimdFetcherForTests(async (url) => ({
      status: 200,
      body: JSON.stringify({ client_id: url, client_name: 'Doc', redirect_uris: [REDIRECT] }),
    }))
    const pending = await flow.startAuthorization({
      client_id: cimd,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: pkcePair().challenge,
      code_challenge_method: 'S256',
    })
    // The document is older than a day and now gone: approval refuses instead of using the cached copy.
    await db
      .update(schema.oauthClient)
      .set({ fetchedAt: new Date(Date.now() - 2 * 24 * 3600_000) })
      .where(eq(schema.oauthClient.id, cimd))
    setCimdFetcherForTests(async () => ({ status: 404, body: '' }))
    await expect(
      flow.approveAuthorization((pending as { requestId: string }).requestId, f.memberId, {
        scopes: ['tasks:read'],
        projectIds: [f.proj.id],
        includePersonal: false,
      })
    ).rejects.toMatchObject({ statusCode: 400 })
    await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, cimd))
  })

  it('12: task_changes leaves out deleted tasks and never formats references in created', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
    const start = (await call(ctx, 'task_changes', {})).body.nextCursor
    const gone = await createTask(f.proj, f.ownerId, { title: 'Secret deleted task' })
    await softDeleteTask(f.proj.id, gone.id, f.ownerId)
    await createTask(f.proj, f.ownerId, { title: 'Visible task' })
    const { body } = await call(ctx, 'task_changes', { cursor: start })
    expect(JSON.stringify(body)).not.toContain('Secret deleted task')
    const created = body.changes.find(
      (c: { title: string; type: string }) => c.title === 'Visible task' && c.type === 'created'
    )
    expect(created.description).toBe('created the task')
  })
})
