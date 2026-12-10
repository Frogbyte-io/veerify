import { randomBytes, randomUUID } from 'node:crypto'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { product, project } from '../../server/database/schema/feedback'
import {
  agentWebhook,
  oauthClient,
  oauthEventDelivery,
  oauthEventSubscription,
} from '../../server/database/schema/oauth'
import { runConnectionTool } from '../../server/mcp/connection/server'
import { connectionTools } from '../../server/mcp/connection/tools'
import type { ConnectionContext } from '../../server/mcp/connection/context'
import {
  purgeFinishedDeliveries,
  runMcpEvents,
  setBeforeMcpEventsPassForTests,
} from '../../server/services/mcp-events/dispatch'
import * as events from '../../server/services/mcp-events/subscriptions'
import { purgeUnusedDynamicClients } from '../../server/services/oauth/flow'
import { resolveOAuthClient, setCimdFetcherForTests } from '../../server/services/oauth/clients'
import {
  deleteAgentWebhook,
  saveAgentWebhook,
  setHandoffSenderForTests,
  testAgentWebhook,
  verifyHandoffSignature,
} from '../../server/services/agent-handoff'
import { supportInbox, supportInboxMember } from '../../server/database/schema/support'
import { authorizeAndApprove, cleanupClients, connect, REDIRECT, registerClient } from './oauth-helpers'
import { settleBlockedBehind, taskFixture } from './task-fixtures'

const f = taskFixture('oauth_house')
const SECRET = `whsec_${randomBytes(32).toString('base64')}`
const DAY = 24 * 3600_000

async function call(ctx: ConnectionContext, name: string, args: Record<string, unknown> = {}) {
  const tool = connectionTools.find((t) => t.name === name)!
  const parsed = (await import('zod')).z.object(tool.inputSchema).parse(args)
  const result = await runConnectionTool(tool, ctx, parsed)
  return { isError: Boolean(result.isError), body: JSON.parse((result.content[0] as { text: string }).text) }
}

describe('OAuth connection housekeeping and Inbox-only projects (real Postgres)', () => {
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
    setCimdFetcherForTests(null)
    setHandoffSenderForTests(null)
    await f.teardown()
    await cleanupClients()
  })

  it('deletes finished deliveries after 7 days, never pending ones or recent ones', async () => {
    const { ctx } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const { id: subscriptionId } = await events.subscribe(ctx, {
      name: 'feedback.created',
      arguments: {},
      delivery: { mode: 'webhook', url: 'https://receiver.example.test/house', secret: SECRET },
    })
    const [sub] = await db.select().from(oauthEventSubscription).where(eq(oauthEventSubscription.id, subscriptionId))
    const row = (status: string, ageDays: number) => ({
      id: randomUUID(),
      subscriptionId,
      sourceKey: `house:${randomUUID()}`,
      name: 'feedback.created',
      generation: sub!.generation,
      data: {},
      status,
      createdAt: new Date(Date.now() - ageDays * DAY),
    })
    const rows = {
      oldDelivered: row('delivered', 8),
      oldFailed: row('failed', 8),
      oldPending: row('pending', 8),
      recentDelivered: row('delivered', 1),
    }
    await db.insert(oauthEventDelivery).values(Object.values(rows))
    // Through the job, in a pass that fails: housekeeping still runs (finally).
    setBeforeMcpEventsPassForTests(async () => {
      throw new Error('pass failed')
    })
    try {
      await expect(runMcpEvents()).rejects.toThrow('pass failed')
    } finally {
      setBeforeMcpEventsPassForTests(null)
    }
    const left = (
      await db
        .select({ id: oauthEventDelivery.id })
        .from(oauthEventDelivery)
        .where(
          inArray(
            oauthEventDelivery.id,
            Object.values(rows).map((r) => r.id)
          )
        )
    ).map((r) => r.id)
    expect(left.sort()).toEqual([rows.oldPending.id, rows.recentDelivered.id].sort())
  })

  it('deletes dynamic clients nobody connected after 30 days (abandoned consents too), never a connected one', async () => {
    const unused = await registerClient('Abandoned')
    // Approved but never redeemed: a grant without a token, which Connected apps does not show either.
    const abandoned = await registerClient('Consent abandoned')
    await authorizeAndApprove(abandoned, f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    // Connected (a token was issued); lastUsedAt cleared so only the token guard keeps it.
    const { clientId: connected } = await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [f.proj.id] })
    const recent = await registerClient('Fresh')
    await db
      .update(oauthClient)
      .set({ createdAt: new Date(Date.now() - 31 * DAY), lastUsedAt: null })
      .where(inArray(oauthClient.id, [unused, abandoned, connected]))
    await purgeUnusedDynamicClients()
    const left = (
      await db
        .select({ id: oauthClient.id })
        .from(oauthClient)
        .where(inArray(oauthClient.id, [unused, abandoned, connected, recent]))
    ).map((r) => r.id)
    expect(left.sort()).toEqual([connected, recent].sort())
  })

  it('backs off a failing CIMD refetch, serving the stale copy; an approval still refetches and fails closed', async () => {
    const clientId = `https://dot-${randomUUID().slice(0, 8)}.example.test/client.json`
    let fetches = 0
    let ok = true
    setCimdFetcherForTests(async (url) => {
      fetches++
      return ok
        ? { status: 200, body: JSON.stringify({ client_id: url, client_name: 'Dot', redirect_uris: [REDIRECT] }) }
        : { status: 500, body: '' }
    })
    try {
      await resolveOAuthClient(clientId)
      await db
        .update(oauthClient)
        .set({ fetchedAt: new Date(Date.now() - 2 * DAY) })
        .where(eq(oauthClient.id, clientId))
      ok = false
      fetches = 0
      expect((await resolveOAuthClient(clientId)).name).toBe('Dot')
      expect(fetches).toBe(1)
      // Within the backoff: the stale copy, no new fetch.
      expect((await resolveOAuthClient(clientId)).name).toBe('Dot')
      expect(fetches).toBe(1)
      // An approval (`fresh`) ignores the backoff and fails closed.
      await expect(resolveOAuthClient(clientId, { fresh: true })).rejects.toBeTruthy()
      expect(fetches).toBe(2)
    } finally {
      setCimdFetcherForTests(null)
      await db.delete(oauthClient).where(eq(oauthClient.id, clientId))
    }
  })

  it('serializes agent webhook changes: a rotation racing a removal is refused; a rotated secret is the stored one', async () => {
    await saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/house' })
    try {
      const outcome = await settleBlockedBehind(
        async (tx) => {
          await tx.execute(
            sql`select 1 from ${agentWebhook} where ${agentWebhook.organizationId} = ${f.orgId} for update`
          )
        },
        () => saveAgentWebhook(f.orgId, f.ownerId, { rotateSecret: true }),
        async (tx) => {
          await tx.delete(agentWebhook).where(eq(agentWebhook.organizationId, f.orgId))
        }
      )
      expect(outcome.status).toBe('rejected')
      expect((outcome as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })

      await saveAgentWebhook(f.orgId, f.ownerId, { name: 'Agent', url: 'https://agent.example.test/house' })
      const rotated = await saveAgentWebhook(f.orgId, f.ownerId, { rotateSecret: true })
      const sent: Array<{ headers: Record<string, string>; body: string }> = []
      setHandoffSenderForTests(async (_url, init) => {
        sent.push(init as never)
        return { status: 202 }
      })
      await testAgentWebhook(f.orgId)
      expect(
        verifyHandoffSignature({
          secret: rotated.secret!,
          timestamp: sent[0]!.headers['x-veerify-timestamp']!,
          body: sent[0]!.body,
          signature: sent[0]!.headers['x-veerify-signature']!,
        })
      ).toBe(true)
    } finally {
      setHandoffSenderForTests(null)
      await deleteAgentWebhook(f.orgId).catch(() => false)
    }
  })

  it('list_projects shows an Inbox-only project to a connection with inbox:read, and only to it', async () => {
    const inboxOnly = { id: `oauth_house_inbox_${randomUUID().slice(0, 8)}`, productId: randomUUID() }
    await db.insert(project).values({
      id: inboxOnly.id,
      organizationId: f.orgId,
      name: 'Inbox only',
      slug: inboxOnly.id.replaceAll('_', '-'),
      settings: { feedbackEnabled: false, tasksEnabled: false, supportEnabled: true },
    })
    await db.insert(product).values({ id: inboxOnly.productId, projectId: inboxOnly.id, name: 'Main', slug: 'main' })
    // Listed only where the user can work an inbox: none yet, then one they are an agent in.
    const early = (await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [inboxOnly.id] })).ctx
    expect((await call(early, 'list_projects')).body.projects).toEqual([])
    const inboxId = randomUUID()
    await db.insert(supportInbox).values({
      id: inboxId,
      projectId: inboxOnly.id,
      name: 'Support',
      slug: `h-${randomUUID().slice(0, 8)}`,
      emailAddress: `house-${randomUUID()}@example.com`,
    })
    await db.insert(supportInboxMember).values({ id: randomUUID(), inboxId, userId: f.memberId, role: 'agent' })
    const withInbox = (await connect(f.memberId, { scopes: ['inbox:read'], projectIds: [inboxOnly.id] })).ctx
    const listed = await call(withInbox, 'list_projects')
    expect(listed.body.projects).toEqual([expect.objectContaining({ id: inboxOnly.id, inbox: true, tasks: false })])
    const withoutInbox = (await connect(f.memberId, { scopes: ['feedback:read'], projectIds: [inboxOnly.id] })).ctx
    expect((await call(withoutInbox, 'list_projects')).body.projects).toEqual([])
  })
})
