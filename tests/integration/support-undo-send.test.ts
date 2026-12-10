import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  contact,
  conversation,
  conversationMessage,
  conversationStatusEvent,
  supportInbox,
  supportOutboundDelivery,
} from '../../server/database/schema/support'
import { claimNextOutboundDelivery, enqueueOutboundDelivery } from '../../server/utils/outbound-delivery'
import { undoConversationReply } from '../../server/utils/support-undo-send'

/** Undo send (#38): a held reply can be taken back by its author before a worker claims it. */
const run = randomUUID()
const ids = {
  org: `undo_org_${run}`,
  project: `undo_project_${run}`,
  inbox: `undo_inbox_${run}`,
  user: `undo_user_${run}`,
  other: `undo_other_${run}`,
  contact: `undo_contact_${run}`,
}
let displayId = 740000 + Math.floor(Math.random() * 1000)

/** A conversation as it was, then a reply held for Undo, written the way a reply commit writes it. */
async function heldReply(
  input: {
    holdMs?: number
    resolve?: boolean
    /** Resolved after the reply by something else (not "send and resolve"). */
    resolvedSeparately?: boolean
    before?: Partial<typeof conversation.$inferInsert>
  } = {}
) {
  const conversationId = `undo_conversation_${randomUUID()}`
  const before = {
    status: 'open',
    firstResponseAt: null,
    nextResponseDueAt: new Date(Date.now() + 3600_000),
    lastAgentReplyAt: null,
    resolvedAt: null,
    ...input.before,
  }
  await db.insert(conversation).values({
    id: conversationId,
    inboxId: ids.inbox,
    projectId: ids.project,
    contactId: ids.contact,
    displayId: displayId++,
    subject: 'Undo',
    ...before,
  })
  const messageId = `undo_message_${randomUUID()}`
  const sentAt = new Date()
  await db.transaction(async (tx) => {
    await tx.insert(conversationMessage).values({
      id: messageId,
      conversationId,
      kind: 'outgoing',
      body: 'Sorry, wrong customer',
      senderKind: 'agent',
      senderUserId: ids.user,
      createdAt: sentAt,
    })
    await tx
      .update(conversation)
      .set({
        firstResponseAt: before.firstResponseAt ?? sentAt,
        lastAgentReplyAt: sentAt,
        nextResponseDueAt: null,
        ...(input.resolve || input.resolvedSeparately ? { status: 'resolved', resolvedAt: sentAt } : {}),
      })
      .where(eq(conversation.id, conversationId))
    await enqueueOutboundDelivery(tx, {
      messageId,
      payload: { to: 'customer@example.com', subject: 'Re: Undo' },
      holdUntil: new Date(sentAt.getTime() + (input.holdMs ?? 20_000)),
      undoState: {
        firstResponseAt: before.firstResponseAt?.toISOString() ?? null,
        nextResponseDueAt: before.nextResponseDueAt?.toISOString() ?? null,
        lastAgentReplyAt: before.lastAgentReplyAt?.toISOString() ?? null,
        status: before.status,
        resolvedAt: before.resolvedAt?.toISOString() ?? null,
        resolve: input.resolve === true,
      },
    })
  })
  return { conversationId, messageId, before }
}

const rowOf = async (id: string) => (await db.select().from(conversation).where(eq(conversation.id, id)))[0]!
const messagesOf = (id: string) =>
  db.select().from(conversationMessage).where(eq(conversationMessage.conversationId, id))

beforeAll(async () => {
  await db.insert(organization).values({ id: ids.org, name: 'Undo Org', slug: `undo-${run}` })
  await db.insert(project).values({ id: ids.project, name: 'Undo', slug: `undo-${run}`, organizationId: ids.org })
  await db.insert(user).values([
    { id: ids.user, name: 'Undo Agent', email: `undo-${run}@example.com` },
    { id: ids.other, name: 'Other Agent', email: `undo-other-${run}@example.com` },
  ])
  await db.insert(supportInbox).values({
    id: ids.inbox,
    projectId: ids.project,
    name: 'Undo Inbox',
    slug: `undo-inbox-${run}`,
    emailAddress: `undo-${run}@example.com`,
  })
  await db
    .insert(contact)
    .values({ id: ids.contact, projectId: ids.project, name: 'Customer', email: `undo-c-${run}@example.com` })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ids.org))
  await db.delete(user).where(eq(user.id, ids.user))
  await db.delete(user).where(eq(user.id, ids.other))
})

describe('undo send (real Postgres)', () => {
  it('a held reply waits in the outbox until its hold ends', async () => {
    const { messageId } = await heldReply()
    const [row] = await db
      .select()
      .from(supportOutboundDelivery)
      .where(eq(supportOutboundDelivery.messageId, messageId))
    expect(row).toMatchObject({ status: 'pending', attemptCount: 0, leaseExpiresAt: null })
    expect(row!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 15_000)
    expect(row!.undoState).toMatchObject({ status: 'open', firstResponseAt: null })
  })

  it('undo removes the reply, puts the conversation back and returns the text', async () => {
    const { conversationId, messageId, before } = await heldReply()
    const result = await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect(result.body).toBe('Sorry, wrong customer')
    expect(await messagesOf(conversationId)).toEqual([])
    expect(
      await db.select().from(supportOutboundDelivery).where(eq(supportOutboundDelivery.messageId, messageId))
    ).toEqual([])
    expect(await rowOf(conversationId)).toMatchObject({
      firstResponseAt: null,
      lastAgentReplyAt: null,
      nextResponseDueAt: before.nextResponseDueAt,
    })
  })

  it('a resolve sent with the reply is undone too, with its status event', async () => {
    const { conversationId, messageId } = await heldReply({ resolve: true })
    await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect(await rowOf(conversationId)).toMatchObject({ status: 'open', resolvedAt: null })
    const events = await db
      .select()
      .from(conversationStatusEvent)
      .where(
        and(eq(conversationStatusEvent.conversationId, conversationId), eq(conversationStatusEvent.toStatus, 'open'))
      )
    expect(events).toHaveLength(1)
  })

  it('a resolve not sent with the reply stays', async () => {
    const { conversationId, messageId } = await heldReply({ resolvedSeparately: true })
    await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect((await rowOf(conversationId)).status).toBe('resolved')
  })

  it('undoing send-and-resolve on a closed conversation keeps its resolution time', async () => {
    const closedAt = new Date(Date.now() - 7200_000)
    const { conversationId, messageId } = await heldReply({
      resolve: true,
      before: { status: 'closed', resolvedAt: closedAt },
    })
    await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect(await rowOf(conversationId)).toMatchObject({ status: 'closed', resolvedAt: closedAt })
  })

  it('a reply with a later reply after it cannot be undone', async () => {
    const { conversationId, messageId } = await heldReply()
    await db.insert(conversationMessage).values({
      id: `undo_message_${randomUUID()}`,
      conversationId,
      kind: 'outgoing',
      body: 'Later reply',
      senderKind: 'agent',
      senderUserId: ids.user,
      createdAt: new Date(Date.now() + 1000),
    })
    await expect(undoConversationReply({ conversationId, messageId, userId: ids.user })).rejects.toMatchObject({
      statusCode: 409,
      data: { error: { code: 'LATER_REPLY' } },
    })
    expect(await messagesOf(conversationId)).toHaveLength(2)
  })

  it('a first reply time set by an earlier reply stays', async () => {
    const earlier = new Date(Date.now() - 3600_000)
    const { conversationId, messageId } = await heldReply({ before: { firstResponseAt: earlier } })
    await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect((await rowOf(conversationId)).firstResponseAt).toEqual(earlier)
  })

  it('only its author can undo, and not after the hold', async () => {
    const mine = await heldReply()
    await expect(
      undoConversationReply({ conversationId: mine.conversationId, messageId: mine.messageId, userId: ids.other })
    ).rejects.toMatchObject({ statusCode: 403, data: { error: { code: 'FORBIDDEN' } } })
    const late = await heldReply({ holdMs: 1 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await expect(
      undoConversationReply({ conversationId: late.conversationId, messageId: late.messageId, userId: ids.user })
    ).rejects.toMatchObject({ statusCode: 409, data: { error: { code: 'ALREADY_SENT' } } })
    expect(await messagesOf(late.conversationId)).toHaveLength(1)
  })

  it('the first claim after the hold marks the reply as released (its automation runs then)', async () => {
    const late = await heldReply({ holdMs: 1 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Older claimable rows (other suites' leftovers) come first; claim until this one.
    let claim = await claimNextOutboundDelivery()
    for (let i = 0; claim && claim.messageId !== late.messageId && i < 100; i++)
      claim = await claimNextOutboundDelivery()
    expect(claim).toMatchObject({ messageId: late.messageId, attemptCount: 1, releasedFromHold: true })
  })
})
