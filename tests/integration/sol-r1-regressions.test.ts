/**
 * Regressions for the first security review of the dot connection (plan D1–D13): one test per finding.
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
const { member, organization } = await import('../../server/database/schema/auth')
const { feedback, product, project } = await import('../../server/database/schema/feedback')
const schema = await import('../../server/database/schema/oauth')
const support = await import('../../server/database/schema/support')
const { task, taskActivity } = await import('../../server/database/schema/tasks')
const { runConnectionTool } = await import('../../server/mcp/connection/server')
const { connectionTools } = await import('../../server/mcp/connection/tools')
const { resolveOAuthClient, setCimdFetcherForTests } = await import('../../server/services/oauth/clients')
const flow = await import('../../server/services/oauth/flow')
const events = await import('../../server/services/mcp-events/subscriptions')
const { runMcpEvents, deliverMcpEvents } = await import('../../server/services/mcp-events/dispatch')
const handoff = await import('../../server/services/agent-handoff')
const { createTask } = await import('../../server/services/tasks/tasks')
const { setFeedSettleMsForTests } = await import('../../server/mcp/connection/changes')
const { taskFixture, settleBlockedBehind } = await import('./task-fixtures')
const { cleanupClients, connect, pkcePair, REDIRECT, registerClient } = await import('./oauth-helpers')

const f = taskFixture('sol_r1')
const ids = {
  inbox: `sol_r1_inbox_${randomUUID()}`,
  contact: `sol_r1_contact_${randomUUID()}`,
  conv: `sol_r1_conv_${randomUUID()}`,
  thirdOrg: `sol_r1_org3_${randomUUID()}`,
  twinA: `sol_r1_twin_a_${randomUUID()}`,
  twinB: `sol_r1_twin_b_${randomUUID()}`,
}
const ALL = ['feedback:read', 'tasks:read', 'tasks:write', 'agents:handoff', 'inbox:read', 'inbox:draft', 'inbox:send']
const SECRET = `whsec_${randomBytes(32).toString('base64')}`

function restoreEnv(name: 'STATUS_MONITOR_ALLOW_PRIVATE' | 'OAUTH_REDIRECT_HOSTS', value: string | undefined) {
  if (value !== undefined) process.env[name] = value
  else if (name === 'STATUS_MONITOR_ALLOW_PRIVATE') delete process.env.STATUS_MONITOR_ALLOW_PRIVATE
  else delete process.env.OAUTH_REDIRECT_HOSTS
}

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const { z } = await import('zod')
  const result = await runConnectionTool(tool, ctx, z.object(tool.inputSchema).parse(args))
  return { isError: Boolean(result.isError), body: JSON.parse((result.content[0] as { text: string }).text) }
}

describe('security review round 1 regressions (real Postgres)', () => {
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
      slug: `r1-${randomUUID().slice(0, 8)}`,
      emailAddress: `support-${randomUUID()}@example.com`,
    })
    await db
      .insert(support.supportInboxMember)
      .values({ id: randomUUID(), inboxId: ids.inbox, userId: f.memberId, role: 'agent' })
    // A contact without a name: events must not fall back to the email address.
    await db.insert(support.contact).values({ id: ids.contact, projectId: f.proj.id, email: 'private@example.org' })
    await db.insert(support.conversation).values({
      id: ids.conv,
      inboxId: ids.inbox,
      projectId: f.proj.id,
      contactId: ids.contact,
      displayId: 1,
      subject: 'Help',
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
    await db.delete(task).where(inArray(task.projectId, [f.proj.id, f.other.id, ids.twinA, ids.twinB]))
    await db.delete(feedback).where(inArray(feedback.projectId, [f.proj.id, f.other.id]))
    await db.delete(support.conversation).where(eq(support.conversation.projectId, f.proj.id))
    await db.delete(support.supportInbox).where(eq(support.supportInbox.projectId, f.proj.id))
    await db.delete(schema.agentWebhook).where(eq(schema.agentWebhook.organizationId, f.orgId))
    await db.delete(organization).where(eq(organization.id, ids.thirdOrg))
    await f.teardown()
    await cleanupClients()
  })

  it('1: task_changes never repeats activity data that names other projects or feedback', async () => {
    const created = await createTask(f.proj, f.ownerId, { title: 'Linked' })
    await db.insert(taskActivity).values({
      id: randomUUID(),
      taskId: created.id,
      actorUserId: f.ownerId,
      kind: 'feedback_linked',
      data: { feedbackId: 'other-project-post', title: 'Confidential roadmap item' },
      createdAt: new Date(),
    })
    const { ctx } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
    const { body } = await call(ctx, 'task_changes', { since: new Date(Date.now() - 60_000).toISOString() })
    expect(JSON.stringify(body)).not.toContain('Confidential roadmap item')
    expect(body.changes.find((c: { type: string }) => c.type === 'feedback_linked')).toMatchObject({
      description: 'linked feedback',
    })
  })

  it('2: CIMD never fetches private addresses, even with STATUS_MONITOR_ALLOW_PRIVATE', async () => {
    const saved = process.env.STATUS_MONITOR_ALLOW_PRIVATE
    process.env.STATUS_MONITOR_ALLOW_PRIVATE = 'true'
    try {
      await expect(resolveOAuthClient(`https://127.0.0.1/${randomUUID()}.json`)).rejects.toMatchObject({
        code: 'invalid_client',
      })
    } finally {
      restoreEnv('STATUS_MONITOR_ALLOW_PRIVATE', saved)
    }
  })

  it('3: a refresh replay racing the current refresh revokes the grant without a deadlock', async () => {
    const { clientId, tokens } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
    const second = await flow.refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId })
    const results = await Promise.allSettled([
      flow.refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId }),
      flow.refreshAccessToken({ refresh_token: second.refresh_token, client_id: clientId }),
    ])
    for (const result of results) {
      if (result.status === 'rejected') expect((result.reason as { code?: string }).code).toBe('invalid_grant')
    }
    // Whatever the order, the replay revoked the connection: no token from this grant works now.
    for (const result of results) {
      if (result.status === 'fulfilled')
        expect(await flow.resolveOAuthAccessToken(result.value.access_token)).toBeNull()
    }
    expect(await flow.resolveOAuthAccessToken(second.access_token)).toBeNull()
  })

  it('4: a reply waiting on its lock is stopped when the connection is revoked meanwhile', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const outcome = await settleBlockedBehind(
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-outgoing:${ctx.grant.id}`}, 0))`)
        await tx.update(schema.oauthGrant).set({ revokedAt: new Date() }).where(eq(schema.oauthGrant.id, ctx.grant.id))
      },
      () => call(ctx, 'send_reply', { id: ids.conv, body: 'Should never go out' })
    )
    expect(outcome.status).toBe('fulfilled')
    const result = (outcome as PromiseFulfilledResult<Awaited<ReturnType<typeof call>>>).value
    expect(result.isError).toBe(true)
    expect(result.body.error.code).toBe('REVOKED')
    const sent = await db
      .select()
      .from(support.conversationMessage)
      .where(
        and(eq(support.conversationMessage.conversationId, ids.conv), eq(support.conversationMessage.kind, 'outgoing'))
      )
    expect(sent).toHaveLength(0)
  })

  it('5: widening a grant does not widen existing event subscriptions', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const received: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; data?: { feedbackId?: string } }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      received.push(parsed.data?.feedbackId ?? '')
      return { status: 200, body: '' }
    })
    await events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r1', secret: SECRET },
    })
    await runMcpEvents()
    await flow.updateConnectedApp(f.memberId, ctx.grant.id, {
      scopes: ['feedback:read'],
      projectIds: [f.proj.id, f.other.id],
      includePersonal: false,
    })
    const inOld = randomUUID()
    const inNew = randomUUID()
    await db.insert(feedback).values([
      { id: inOld, projectId: f.proj.id, productId: f.productIds.proj, title: 'Old project' },
      { id: inNew, projectId: f.other.id, productId: f.productIds.other, title: 'New project' },
    ])
    await runMcpEvents()
    expect(received).toContain(inOld)
    expect(received).not.toContain(inNew)
  })

  it('6: a retried event is dropped when its task moved out of the grant; sender names never show emails', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['tasks:read', 'inbox:read'], projectIds: [f.proj.id] })
    let status = 500
    const sent: Array<{ name: string; data: Record<string, unknown> }> = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as {
        type?: string
        challenge?: string
        name: string
        data: Record<string, unknown>
      }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      sent.push(parsed)
      return { status, body: '' }
    })
    for (const name of ['task.assigned', 'inbox.message.received']) {
      await events.subscribe(ctx, {
        name,
        arguments: {},
        delivery: { mode: 'webhook', url: 'https://receiver.example.test/r1-6', secret: SECRET },
      })
    }
    await runMcpEvents()
    const moved = await createTask(f.proj, f.ownerId, { title: 'Will move', assigneeIds: [f.memberId] })
    await runMcpEvents()
    expect(sent.filter((e) => e.name === 'task.assigned')).toHaveLength(1)
    // The task moves to the owner's personal tasks before the retry.
    await db.update(task).set({ projectId: null, ownerUserId: f.ownerId }).where(eq(task.id, moved.id))
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.status, 'pending'))
    status = 200
    sent.length = 0
    await deliverMcpEvents()
    expect(sent.filter((e) => e.name === 'task.assigned')).toHaveLength(0)
    const [row] = await db
      .select()
      .from(schema.oauthEventDelivery)
      .where(
        eq(
          schema.oauthEventDelivery.sourceKey,
          `assigned:${
            (
              await db
                .select()
                .from(taskActivity)
                .where(and(eq(taskActivity.taskId, moved.id), eq(taskActivity.kind, 'created')))
            )[0]!.id
          }`
        )
      )
    expect(row?.status ?? 'dropped').toBe('dropped')

    await db.insert(support.conversationMessage).values({
      id: randomUUID(),
      conversationId: ids.conv,
      kind: 'incoming',
      body: 'hi',
      senderKind: 'contact',
      senderContactId: ids.contact,
      deliveryStatus: 'delivered',
    })
    await runMcpEvents()
    const inbox = sent.find((e) => e.name === 'inbox.message.received')
    expect(inbox?.data.senderName).toBe('A customer')
    expect(JSON.stringify(sent)).not.toContain('private@example.org')
  })

  it('7: a refresh asking for fewer scopes is refused instead of returning the full grant', async () => {
    const { clientId, tokens } = await connect(f.memberId, {
      scopes: ['tasks:read', 'tasks:write'],
      projectIds: [f.proj.id],
    })
    await expect(
      flow.refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId, scope: 'tasks:read' })
    ).rejects.toMatchObject({ code: 'invalid_scope' })
    const same = await flow.refreshAccessToken({
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      scope: 'tasks:write tasks:read offline_access',
    })
    expect(same.scope).toBe('tasks:read tasks:write')
  })

  it('8: a tightened OAUTH_REDIRECT_HOSTS applies to clients registered before it', async () => {
    const clientId = await registerClient('Old client')
    const saved = process.env.OAUTH_REDIRECT_HOSTS
    process.env.OAUTH_REDIRECT_HOSTS = 'claude.ai'
    try {
      const outcome = await flow.startAuthorization({
        client_id: clientId,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: pkcePair().challenge,
        code_challenge_method: 'S256',
      })
      expect(outcome).toMatchObject({ kind: 'error', error: 'invalid_request' })
    } finally {
      restoreEnv('OAUTH_REDIRECT_HOSTS', saved)
    }
    // A pending request shows exactly where the code goes.
    const ok = await flow.startAuthorization({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: pkcePair().challenge,
      code_challenge_method: 'S256',
    })
    const consent = await flow.getConsentRequest((ok as { requestId: string }).requestId, f.memberId)
    expect(consent.redirectHost).toBe('chatgpt.com')
  })

  it('10: two delivery workers never send the same event twice', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const counts = new Map<string, number>()
    // The receiver fails at first, so the events stay pending for the two racing workers below.
    let status = 500
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; eventId?: string }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (status !== 200) return { status, body: '' }
      counts.set(parsed.eventId!, (counts.get(parsed.eventId!) ?? 0) + 1)
      await new Promise((resolve) => setTimeout(resolve, 30))
      return { status: 200, body: '' }
    })
    await events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r1-10', secret: SECRET },
    })
    await runMcpEvents()
    await db.insert(feedback).values(
      Array.from({ length: 6 }, (_, i) => ({
        id: randomUUID(),
        projectId: f.proj.id,
        productId: f.productIds.proj,
        title: `Item ${i}`,
      }))
    )
    await runMcpEvents().catch(() => undefined)
    await db
      .update(schema.oauthEventDelivery)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.oauthEventDelivery.status, 'pending'))
    status = 200
    await Promise.all([deliverMcpEvents(), deliverMcpEvents()])
    expect(counts.size).toBeGreaterThanOrEqual(6)
    expect([...counts.values()].every((n) => n === 1)).toBe(true)
  })

  it('11: an event row that committed late (behind the watermark) is still delivered', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const got: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (_url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; data?: { feedbackId?: string } }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      got.push(parsed.data?.feedbackId ?? '')
      return { status: 200, body: '' }
    })
    await events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r1-11', secret: SECRET },
    })
    // A subscription that has been running for a while (the late row is newer than its start).
    await db
      .update(schema.oauthEventSubscription)
      .set({ activeSince: new Date(Date.now() - 10 * 60_000) })
      .where(eq(schema.oauthEventSubscription.grantId, ctx.grant.id))
    await db
      .insert(feedback)
      .values({ id: randomUUID(), projectId: f.proj.id, productId: f.productIds.proj, title: 'Now' })
    await runMcpEvents()
    const lateId = randomUUID()
    await db.insert(feedback).values({
      id: lateId,
      projectId: f.proj.id,
      productId: f.productIds.proj,
      title: 'Late',
      createdAt: new Date(Date.now() - 60_000),
    })
    await runMcpEvents()
    expect(got).toContain(lateId)
  })

  it('12: a task key that exists in two granted workspaces must name its project', async () => {
    await db.insert(organization).values({ id: ids.thirdOrg, name: 'Third', slug: `third-${randomUUID()}` })
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: ids.thirdOrg, userId: f.memberId, role: 'member' })
    const twinA = { id: ids.twinA, organizationId: f.orgId, name: 'Zeta' }
    const twinB = { id: ids.twinB, organizationId: ids.thirdOrg, name: 'Zeta' }
    await db.insert(project).values([
      { ...twinA, slug: `zeta-a-${randomUUID()}`, settings: { tasksEnabled: true } },
      { ...twinB, slug: `zeta-b-${randomUUID()}`, settings: { tasksEnabled: true } },
    ])
    await db.insert(product).values([
      { id: randomUUID(), projectId: twinA.id, name: 'Main', slug: 'main' },
      { id: randomUUID(), projectId: twinB.id, name: 'Main', slug: 'main' },
    ])
    const a = await createTask(twinA, f.ownerId, { title: 'In A' })
    const b = await createTask(twinB, f.memberId, { title: 'In B' })
    expect(a.key).toBe(b.key)
    const { ctx } = await connect(f.memberId, {
      scopes: ['tasks:read', 'tasks:write'],
      projectIds: [twinA.id, twinB.id],
    })
    const ambiguous = await call(ctx, 'update_task', { key: a.key, status: 'done' })
    expect(ambiguous.body.error.code).toBe('AMBIGUOUS_TASK_KEY')
    const named = await call(ctx, 'get_task', { key: b.key, project: twinB.id })
    expect(named.body.title).toBe('In B')
    // r5-10: a project the key cannot be followed from (Tasks off) is neither a match nor named in the error.
    await db
      .update(project)
      .set({ settings: { tasksEnabled: false } })
      .where(eq(project.id, twinB.id))
    const single = await call(ctx, 'get_task', { key: a.key })
    expect(single.isError, JSON.stringify(single.body)).toBe(false)
    expect(single.body.title).toBe('In A')
    await db
      .update(project)
      .set({ settings: { tasksEnabled: true } })
      .where(eq(project.id, twinB.id))
  })

  it('13: parallel handoffs of one task start one agent run', async () => {
    await handoff.saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/hook' })
    let calls = 0
    handoff.setHandoffSenderForTests(async () => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { status: 202 }
    })
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Hand me once' })
    const results = await Promise.all([1, 2, 3].map(() => call(ctx, 'hand_off_to_agent', { key: target.key })))
    expect(calls).toBe(1)
    expect(results.filter((r) => !r.isError)).toHaveLength(1)
    expect(results.filter((r) => r.isError).every((r) => r.body.error.code === 'TOO_SOON')).toBe(true)
  })

  it('r1b-3: a write checks the grant as it is now, not as it was when the request started', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    await db
      .update(schema.oauthGrant)
      .set({ scopes: ['tasks:read'] })
      .where(eq(schema.oauthGrant.id, ctx.grant.id))
    const write = await call(ctx, 'create_task', { project: f.proj.id, title: 'Stale permission' })
    expect(write.body.error.code).toBe('INSUFFICIENT_SCOPE')
    const { ctx: ctx2 } = await connect(f.memberId, { scopes: ALL, projectIds: [f.proj.id] })
    const target = await createTask(f.proj, f.ownerId, { title: 'Moved out' })
    await db
      .update(schema.oauthGrant)
      .set({ projectIds: [f.other.id] })
      .where(eq(schema.oauthGrant.id, ctx2.grant.id))
    const handed = await call(ctx2, 'hand_off_to_agent', { key: target.key })
    expect(handed.isError).toBe(true)
  })

  it('r1b-4: approval refuses a callback the client no longer lists', async () => {
    const clientId = await registerClient('Changing client')
    const outcome = await flow.startAuthorization({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: pkcePair().challenge,
      code_challenge_method: 'S256',
    })
    await db
      .update(schema.oauthClient)
      .set({ redirectUris: ['https://chatgpt.com/other'] })
      .where(eq(schema.oauthClient.id, clientId))
    await expect(
      flow.approveAuthorization((outcome as { requestId: string }).requestId, f.memberId, {
        scopes: ['tasks:read'],
        projectIds: [f.proj.id],
        includePersonal: false,
      })
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('r1b-7: a leaked code or refresh token without its bindings cannot disconnect the app', async () => {
    const { clientId, tokens, ctx } = await connect(f.memberId, { scopes: ['tasks:read'], projectIds: [f.proj.id] })
    const [request] = await db
      .select()
      .from(schema.oauthAuthorizationRequest)
      .where(eq(schema.oauthAuthorizationRequest.grantId, ctx.grant.id))
    // Replaying the (redeemed) code with a wrong verifier: refused, the connection stays.
    await db
      .update(schema.oauthAuthorizationRequest)
      .set({ codeHash: (await import('../../server/services/oauth/protocol')).hashOAuthSecret('vfy_oac_known') })
      .where(eq(schema.oauthAuthorizationRequest.id, request!.id))
    await expect(
      flow.exchangeAuthorizationCode({
        code: 'vfy_oac_known',
        code_verifier: pkcePair().verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
      })
    ).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(await flow.resolveOAuthAccessToken(tokens.access_token)).not.toBeNull()
    // A used refresh token presented by another client: refused, the connection stays.
    const next = await flow.refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: clientId })
    await expect(
      flow.refreshAccessToken({ refresh_token: tokens.refresh_token, client_id: 'someone-else' })
    ).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(await flow.resolveOAuthAccessToken(next.access_token)).not.toBeNull()
  })

  it('r1b-8: a subscription never receives events from before it started', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const got: string[] = []
    events.setCallbackCheckForTests(async (raw) => String(raw))
    events.setEventSenderForTests(async (url, init) => {
      const parsed = JSON.parse(init.body) as { type?: string; challenge?: string; data?: { feedbackId?: string } }
      if (parsed.type === 'verification') return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) }
      if (url.endsWith('/r1b-8')) got.push(parsed.data?.feedbackId ?? '')
      return { status: 200, body: '' }
    })
    await runMcpEvents()
    const before = randomUUID()
    await db.insert(feedback).values({
      id: before,
      projectId: f.proj.id,
      productId: f.productIds.proj,
      title: 'Before',
      createdAt: new Date(Date.now() - 5_000),
    })
    await events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/r1b-8', secret: SECRET },
    })
    const afterId = randomUUID()
    await db
      .insert(feedback)
      .values({ id: afterId, projectId: f.proj.id, productId: f.productIds.proj, title: 'After' })
    await runMcpEvents()
    expect(got).toContain(afterId)
    expect(got).not.toContain(before)
  })

  it('r1b-11: redirect URIs cannot carry response parameters', async () => {
    const { registerDynamicClient } = await import('../../server/services/oauth/clients')
    await expect(
      registerDynamicClient({ redirect_uris: ['https://chatgpt.com/cb?iss=https://evil.example'] })
    ).rejects.toMatchObject({ code: 'invalid_redirect_uri' })
  })
})
