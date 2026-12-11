import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  automationRule,
  automationRuleRun,
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  supportInbox,
  supportOutboundDelivery,
  supportTag,
} from '../../server/database/schema/support'
import { notHeldForUndo } from '../../server/utils/outbound-delivery'
import { commitMessageWithAttachments } from '../../server/utils/support-attachment-finalization'
import { releaseHeldReply, runHeldReplyFollowUps } from '../../server/utils/support-reply-hold'
import { undoConversationReply } from '../../server/utils/support-undo-send'

/**
 * Undo send (#38): a held reply changes nothing else until its hold is released; its author can take it back before
 * then; the release applies the reply's conversation changes, and its follow-ups run its rules once and its resolve.
 */
const run = randomUUID()
const ids = {
  org: `undo_org_${run}`,
  project: `undo_project_${run}`,
  inbox: `undo_inbox_${run}`,
  user: `undo_user_${run}`,
  other: `undo_other_${run}`,
  contact: `undo_contact_${run}`,
  tag: `undo_tag_${run}`,
}
let displayId = 740000 + Math.floor(Math.random() * 1000)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function newConversation(values: Partial<typeof conversation.$inferInsert> = {}) {
  const id = `undo_conversation_${randomUUID()}`
  await db.insert(conversation).values({
    id,
    inboxId: ids.inbox,
    projectId: ids.project,
    contactId: ids.contact,
    displayId: displayId++,
    subject: 'Undo',
    status: 'open',
    nextResponseDueAt: new Date(Date.now() + 3600_000),
    ...values,
  })
  return id
}

/** A reply committed the way the Inbox commits one, held for `holdMs`. */
async function heldReply(
  conversationId: string,
  input: { holdMs?: number; resolve?: boolean; body?: string; userId?: string } = {}
) {
  const [existing] = await db.select().from(conversation).where(eq(conversation.id, conversationId))
  const messageId = `undo_message_${randomUUID()}`
  const committed = await commitMessageWithAttachments({
    reservation: [],
    conversationId,
    userId: input.userId ?? ids.user,
    existingConversation: existing!,
    outgoing: {
      channelMessageId: `${messageId}@example.com`,
      inReplyTo: null,
      referencesForStorage: null,
      deliveryPayload: { to: 'customer@example.com', subject: 'Re: Undo' },
    },
    holdForUndo: { ms: input.holdMs ?? 20_000, resolve: input.resolve === true, automation: true },
    message: {
      id: messageId,
      kind: 'outgoing',
      body: input.body ?? 'Sorry, wrong customer',
      bodyHtml: null,
      isPrivate: false,
      channelMessageId: `${messageId}@example.com`,
      inReplyTo: null,
      channelHeaders: null,
      deliveryStatus: 'pending',
    },
  })
  const [delivery] = await db
    .select()
    .from(supportOutboundDelivery)
    .where(eq(supportOutboundDelivery.messageId, messageId))
  return { messageId, committed, delivery: delivery! }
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
  await db.insert(supportTag).values({ id: ids.tag, projectId: ids.project, name: `Undo ${run}` })
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ids.org))
  await db.delete(user).where(eq(user.id, ids.user))
  await db.delete(user).where(eq(user.id, ids.other))
})

describe('undo send (real Postgres)', () => {
  it('a held reply changes nothing else on the conversation and reports its hold', async () => {
    const conversationId = await newConversation()
    const before = await rowOf(conversationId)
    const { committed, delivery } = await heldReply(conversationId)
    expect(committed.undo!.undoMs).toBeGreaterThan(15_000)
    expect(committed.undo!.undoMs).toBeLessThanOrEqual(20_000)
    expect(delivery).toMatchObject({ status: 'pending', attemptCount: 0, releasedAt: null })
    expect(delivery.hold).toEqual({ resolve: false, automation: true })
    expect(await rowOf(conversationId)).toMatchObject({
      firstResponseAt: null,
      lastAgentReplyAt: null,
      nextResponseDueAt: before.nextResponseDueAt,
      assigneeUserId: null,
    })
  })

  it('undo removes the reply and returns the text', async () => {
    const conversationId = await newConversation()
    const { messageId } = await heldReply(conversationId)
    const result = await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect(result.body).toBe('Sorry, wrong customer')
    expect(await messagesOf(conversationId)).toEqual([])
    expect(
      await db.select().from(supportOutboundDelivery).where(eq(supportOutboundDelivery.messageId, messageId))
    ).toEqual([])
  })

  it('only its author can undo, and not after the hold', async () => {
    const conversationId = await newConversation()
    const mine = await heldReply(conversationId)
    await expect(
      undoConversationReply({ conversationId, messageId: mine.messageId, userId: ids.other })
    ).rejects.toMatchObject({ statusCode: 403, data: { error: { code: 'FORBIDDEN' } } })
    const late = await heldReply(conversationId, { holdMs: 1 })
    await wait(20)
    await expect(
      undoConversationReply({ conversationId, messageId: late.messageId, userId: ids.user })
    ).rejects.toMatchObject({ statusCode: 409, data: { error: { code: 'ALREADY_SENT' } } })
  })

  it('a held reply is never quoted or threaded on', async () => {
    const conversationId = await newConversation()
    const { messageId } = await heldReply(conversationId)
    const visible = await db
      .select({ id: conversationMessage.id })
      .from(conversationMessage)
      .where(and(eq(conversationMessage.conversationId, conversationId), notHeldForUndo()))
    expect(visible.map((row) => row.id)).not.toContain(messageId)
  })

  it('the release applies the reply: times, deadline and auto-claim; Undo is then refused', async () => {
    const conversationId = await newConversation()
    const { messageId, delivery } = await heldReply(conversationId, { holdMs: 1 })
    await wait(20)
    expect(await releaseHeldReply(delivery.id)).toBe(true)
    const [message] = await db.select().from(conversationMessage).where(eq(conversationMessage.id, messageId))
    expect(await rowOf(conversationId)).toMatchObject({
      firstResponseAt: message!.createdAt,
      lastAgentReplyAt: message!.createdAt,
      nextResponseDueAt: null,
      assigneeUserId: ids.user,
    })
    const [released] = await db
      .select()
      .from(supportOutboundDelivery)
      .where(eq(supportOutboundDelivery.id, delivery.id))
    expect(released!.releasedAt).not.toBeNull()
    expect(released!.followUpDueAt).not.toBeNull()
    expect(await releaseHeldReply(delivery.id)).toBe(false)
    await expect(undoConversationReply({ conversationId, messageId, userId: ids.user })).rejects.toMatchObject({
      statusCode: 409,
    })
  })

  it('the release keeps the deadline of a customer message from the hold, and another owner', async () => {
    const conversationId = await newConversation({ assigneeUserId: ids.other })
    const { delivery } = await heldReply(conversationId, { holdMs: 1 })
    const deadline = new Date(Date.now() + 7200_000)
    await db.insert(conversationMessage).values({
      id: `undo_incoming_${randomUUID()}`,
      conversationId,
      kind: 'incoming',
      body: 'One more thing',
      senderKind: 'contact',
      senderContactId: ids.contact,
      createdAt: new Date(Date.now() + 5),
    })
    await db.update(conversation).set({ nextResponseDueAt: deadline }).where(eq(conversation.id, conversationId))
    await wait(20)
    expect(await releaseHeldReply(delivery.id)).toBe(true)
    expect(await rowOf(conversationId)).toMatchObject({ nextResponseDueAt: deadline, assigneeUserId: ids.other })
  })

  it('follow-ups run the reply rules once, on the reply body, then send and resolve', async () => {
    const ruleId = `undo_rule_${randomUUID()}`
    await db.insert(automationRule).values({
      id: ruleId,
      projectId: ids.project,
      inboxId: ids.inbox,
      name: 'Tag apologies',
      trigger: 'message_created',
      conditions: { all: [{ field: 'body', operator: 'contains', value: 'apologies' }] },
      actions: [{ type: 'add_tag', tagId: ids.tag }],
    })
    try {
      const conversationId = await newConversation()
      const { messageId, delivery } = await heldReply(conversationId, {
        holdMs: 1,
        resolve: true,
        body: 'Our apologies for the delay',
      })
      await wait(20)
      expect(await releaseHeldReply(delivery.id)).toBe(true)
      // A newer message does not change what the rule reads.
      await db.insert(conversationMessage).values({
        id: `undo_note_${randomUUID()}`,
        conversationId,
        kind: 'note',
        body: 'Internal note',
        senderKind: 'agent',
        senderUserId: ids.user,
        isPrivate: true,
        createdAt: new Date(Date.now() + 1000),
      })
      expect(await runHeldReplyFollowUps()).toBeGreaterThanOrEqual(1)

      const tags = await db.select().from(conversationTag).where(eq(conversationTag.conversationId, conversationId))
      expect(tags.map((tag) => tag.tagId)).toEqual([ids.tag])
      expect((await rowOf(conversationId)).status).toBe('resolved')
      const runsOf = () => db.select().from(automationRuleRun).where(eq(automationRuleRun.ruleId, ruleId))
      expect(await runsOf()).toMatchObject([{ eventKey: `message_created:${messageId}`, status: 'applied' }])

      // A follow-up run again (a worker died before finishing) does not run the rule twice.
      await db
        .update(supportOutboundDelivery)
        .set({ followUpDueAt: new Date(Date.now() - 1000) })
        .where(eq(supportOutboundDelivery.id, delivery.id))
      await runHeldReplyFollowUps()
      expect(await runsOf()).toHaveLength(1)
    } finally {
      await db.delete(automationRule).where(eq(automationRule.id, ruleId))
    }
  })
})
