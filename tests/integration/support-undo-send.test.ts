import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  automationRule,
  automationRuleRun,
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  csatResponse,
  csatSurvey,
  supportInbox,
  slaPolicy,
  slaTarget,
  supportOutboundDelivery,
  supportTag,
} from '../../server/database/schema/support'
import { runAutomationRules } from '../../server/utils/automation-engine'
import { updateConversation } from '../../server/utils/conversation-update'
import { fileInboundMessage } from '../../server/utils/inbound-intake'
import { notHeldForUndo, visibleWhileHeld } from '../../server/utils/support-held-replies'
import { commitMessageWithAttachments } from '../../server/utils/support-attachment-finalization'
import {
  HOLD_FOLLOW_UP_MAX_ATTEMPTS,
  holdFollowUpLease,
  releaseHeldReply,
  runHeldReplyFollowUps,
} from '../../server/utils/support-reply-hold'
import { runCsatDispatchSweep } from '../../server/utils/csat'
import { runSnoozeWake } from '../../server/utils/support-snooze'
import { undoConversationReply } from '../../server/utils/support-undo-send'

/** Rule actions that can be made to fail, and the webhooks sent. */
const faults = vi.hoisted(() => ({ statusErrors: 0, webhookKeys: [] as (string | undefined)[] }))
vi.mock('../../server/utils/conversation-activity', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../server/utils/conversation-activity')>()
  return {
    ...original,
    applyConversationStatusTransition: async (
      ...args: Parameters<typeof original.applyConversationStatusTransition>
    ) => {
      if (faults.statusErrors > 0) {
        faults.statusErrors--
        throw new Error('Connection terminated')
      }
      return original.applyConversationStatusTransition(...args)
    },
  }
})
vi.mock('../../server/utils/webhook-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/utils/webhook-url')>()),
  postWebhookJson: async (_url: string, _body: unknown, _timeoutMs?: number, idempotencyKey?: string) => {
    faults.webhookKeys.push(idempotencyKey)
    return 200
  },
}))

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
  sla: `undo_sla_${run}`,
}
const NEXT_RESPONSE_MINUTES = 30
let displayId = 740000 + Math.floor(Math.random() * 1000)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A helpdesk conversation opened by a customer email (its Message-ID is `orig-<id>@example.org`). */
async function newConversation(values: Partial<typeof conversation.$inferInsert> = {}) {
  const id = `undo_conversation_${randomUUID()}`
  await db.insert(conversation).values({
    id,
    inboxId: ids.inbox,
    projectId: ids.project,
    contactId: ids.contact,
    displayId: displayId++,
    subject: `Undo ${id}`,
    status: 'open',
    nextResponseDueAt: new Date(Date.now() + 3600_000),
    lastActivityAt: new Date(Date.now() - 60_000),
    ...values,
  })
  await db.insert(conversationMessage).values({
    id: `undo_first_${randomUUID()}`,
    conversationId: id,
    kind: 'incoming',
    body: 'Hello',
    senderKind: 'contact',
    senderContactId: ids.contact,
    channelMessageId: `orig-${id}@example.org`,
    createdAt: new Date(Date.now() - 60_000),
  })
  return id
}

/** A customer email through real inbound intake, replying to `inReplyTo` (a stored Message-ID). */
async function customerWrites(inReplyTo: string, body = 'One more thing', receivedAt = new Date()) {
  const [inbox] = await db.select().from(supportInbox).where(eq(supportInbox.id, ids.inbox))
  return db.transaction((tx) =>
    fileInboundMessage(tx, {
      inbox: { ...inbox!, autoReplyEnabled: false, autoReplyTemplate: null },
      mailAddressId: null,
      behaviour: 'helpdesk',
      message: {
        messageId: `customer-${randomUUID()}@example.org`,
        inReplyTo,
        references: [inReplyTo],
        // Its own address: header threading is not tied to the contact.
        from: { address: `undo-writer-${run}@example.com`, name: 'Customer' },
        to: [{ address: inbox!.emailAddress! }],
        cc: [],
        envelopeRecipients: [{ address: inbox!.emailAddress! }],
        subject: 'Re: something',
        text: body,
        html: null,
        attachments: [],
        receivedAt,
        rawHeaders: {},
        isSpam: false,
      },
      body,
      bodyHtml: null,
      threading: 'thread',
      ownAddresses: new Set([inbox!.emailAddress!]),
      attachments: [],
    })
  )
}

/** End a reply's hold now and release it. */
async function release(deliveryId: string) {
  await db
    .update(supportOutboundDelivery)
    .set({ nextAttemptAt: new Date(Date.now() - 1000) })
    .where(eq(supportOutboundDelivery.id, deliveryId))
  return releaseHeldReply(deliveryId)
}

/** Run a released reply's follow-ups now. */
async function followUps(deliveryId: string) {
  await db
    .update(supportOutboundDelivery)
    .set({ followUpDueAt: new Date(Date.now() - 1000) })
    .where(eq(supportOutboundDelivery.id, deliveryId))
  return runHeldReplyFollowUps()
}

/** A reply committed the way the Inbox commits one, held for `holdMs`. */
async function heldReply(
  conversationId: string,
  input: {
    holdMs?: number
    resolve?: boolean
    body?: string
    userId?: string
    behaviour?: 'mail' | 'helpdesk'
  } = {}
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
    holdForUndo: {
      ms: input.holdMs ?? 20_000,
      resolve: input.resolve === true,
      automation: true,
      ...(input.behaviour ? { behaviour: input.behaviour } : {}),
    },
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
  await db.insert(project).values({
    id: ids.project,
    name: 'Undo',
    slug: `undo-${run}`,
    organizationId: ids.org,
    settings: { supportEnabled: true },
  })
  await db.insert(user).values([
    { id: ids.user, name: 'Undo Agent', email: `undo-${run}@example.com` },
    { id: ids.other, name: 'Other Agent', email: `undo-other-${run}@example.com` },
  ])
  await db.insert(member).values(
    [ids.user, ids.other].map((userId) => ({
      id: `undo_member_${randomUUID()}`,
      organizationId: ids.org,
      userId,
      role: 'admin',
      createdAt: new Date(),
    }))
  )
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
  await db
    .insert(slaPolicy)
    .values({ id: ids.sla, projectId: ids.project, name: 'Default', conditions: {}, escalation: {}, isDefault: true })
  await db.insert(slaTarget).values([
    { id: `${ids.sla}_first`, slaPolicyId: ids.sla, metric: 'first_response', targetMinutes: 60 },
    { id: `${ids.sla}_next`, slaPolicyId: ids.sla, metric: 'next_response', targetMinutes: NEXT_RESPONSE_MINUTES },
  ])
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
    expect(delivery.hold).toEqual({
      resolve: false,
      automation: true,
      incomingCount: 1,
      startStatus: 'open',
      startBehaviour: 'helpdesk',
    })
    expect(await rowOf(conversationId)).toMatchObject({
      firstResponseAt: null,
      lastAgentReplyAt: null,
      nextResponseDueAt: before.nextResponseDueAt,
      assigneeUserId: null,
      lastActivityAt: before.lastActivityAt,
      // Not even its update time: nothing on the conversation changed.
      updatedAt: before.updatedAt,
    })
  })

  it('undo removes the reply and returns the text', async () => {
    const conversationId = await newConversation()
    const { messageId } = await heldReply(conversationId)
    const before = await rowOf(conversationId)
    const result = await undoConversationReply({ conversationId, messageId, userId: ids.user })
    expect(result.body).toBe('Sorry, wrong customer')
    expect((await rowOf(conversationId)).updatedAt).toEqual(before.updatedAt)
    expect((await messagesOf(conversationId)).map((m) => m.id)).not.toContain(messageId)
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

  it('until released, a held reply shows only to its author', async () => {
    const conversationId = await newConversation()
    const { messageId, delivery } = await heldReply(conversationId)
    const threadFor = async (userId: string) =>
      (
        await db
          .select({ id: conversationMessage.id })
          .from(conversationMessage)
          .where(and(eq(conversationMessage.conversationId, conversationId), visibleWhileHeld(userId)))
      ).map((row) => row.id)
    expect(await threadFor(ids.user)).toContain(messageId)
    expect(await threadFor(ids.other)).not.toContain(messageId)
    expect(await release(delivery.id)).toBe(true)
    expect(await threadFor(ids.other)).toContain(messageId)
  })

  it('a held reply is never threaded on by inbound mail, nor read by automation as the newest message', async () => {
    const conversationId = await newConversation()
    const { messageId } = await heldReply(conversationId, { body: 'secret apologies' })
    const filed = await customerWrites(`${messageId}@example.com`, 'Unrelated')
    expect(filed.conversationId).not.toBe(conversationId)
    // Newest message of `conversationId` is the held reply; rules read the customer's message instead.
    const ruleId = `undo_rule_${randomUUID()}`
    await db.insert(automationRule).values({
      id: ruleId,
      projectId: ids.project,
      inboxId: ids.inbox,
      name: 'Tag apologies (fallback)',
      trigger: 'conversation_updated',
      conditions: { all: [{ field: 'body', operator: 'contains', value: 'apologies' }] },
      actions: [{ type: 'add_tag', tagId: ids.tag }],
    })
    try {
      const result = await runAutomationRules({ conversationId, trigger: 'conversation_updated', dryRun: true })
      expect(result.evaluations.find((e) => e.ruleId === ruleId)?.matched).toBe(false)
    } finally {
      await db.delete(automationRule).where(eq(automationRule.id, ruleId))
    }
    const visible = await db
      .select({ id: conversationMessage.id })
      .from(conversationMessage)
      .where(and(eq(conversationMessage.conversationId, conversationId), notHeldForUndo()))
    expect(visible.map((row) => row.id)).not.toContain(messageId)
  })

  it('the release applies the reply: times, deadline, activity time and auto-claim; Undo is then refused', async () => {
    const conversationId = await newConversation()
    const before = await rowOf(conversationId)
    const { messageId, delivery } = await heldReply(conversationId)
    expect(await release(delivery.id)).toBe(true)
    const [message] = await db.select().from(conversationMessage).where(eq(conversationMessage.id, messageId))
    const after = await rowOf(conversationId)
    expect(after).toMatchObject({
      firstResponseAt: message!.createdAt,
      lastAgentReplyAt: message!.createdAt,
      nextResponseDueAt: null,
      assigneeUserId: ids.user,
    })
    expect(after.lastActivityAt!.getTime()).toBeGreaterThan(before.lastActivityAt!.getTime())
    // Shared feeds see it from its release on.
    expect(message!.ingestedAt.getTime()).toBeGreaterThan(message!.createdAt.getTime())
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

  it('a customer email during the first reply hold gets its next-reply deadline at release', async () => {
    const conversationId = await newConversation({ assigneeUserId: ids.other })
    const { delivery } = await heldReply(conversationId)
    const filed = await customerWrites(`orig-${conversationId}@example.org`)
    expect(filed.conversationId).toBe(conversationId)
    const [incoming] = await db.select().from(conversationMessage).where(eq(conversationMessage.id, filed.messageId))
    expect(await release(delivery.id)).toBe(true)
    const after = await rowOf(conversationId)
    expect(after.nextResponseDueAt!.getTime()).toBe(incoming!.createdAt.getTime() + NEXT_RESPONSE_MINUTES * 60_000)
    expect(after.assigneeUserId).toBe(ids.other)
  })

  it('a customer email during a later reply hold keeps the deadline intake gave it', async () => {
    const conversationId = await newConversation({ firstResponseAt: new Date(Date.now() - 30_000) })
    const { delivery } = await heldReply(conversationId)
    await customerWrites(`orig-${conversationId}@example.org`)
    const deadline = (await rowOf(conversationId)).nextResponseDueAt
    expect(deadline).not.toBeNull()
    expect(await release(delivery.id)).toBe(true)
    expect((await rowOf(conversationId)).nextResponseDueAt).toEqual(deadline)
  })

  it('delayed customer mail with a Date older than the reply still counts as written during the hold', async () => {
    const conversationId = await newConversation({ firstResponseAt: new Date(Date.now() - 30_000) })
    const { delivery } = await heldReply(conversationId, { resolve: true })
    // Filed now, dated an hour ago (before the reply).
    await customerWrites(`orig-${conversationId}@example.org`, 'Delayed', new Date(Date.now() - 3600_000))
    const deadline = (await rowOf(conversationId)).nextResponseDueAt
    expect(deadline).not.toBeNull()
    expect(await release(delivery.id)).toBe(true)
    // Its deadline stays, and send and resolve does not hide it.
    expect((await rowOf(conversationId)).nextResponseDueAt).toEqual(deadline)
    await followUps(delivery.id)
    expect((await rowOf(conversationId)).status).toBe('open')
  })

  it('send and resolve resolves a snoozed conversation that is still snoozed', async () => {
    const conversationId = await newConversation({
      status: 'snoozed',
      snoozedUntil: new Date(Date.now() + 3600_000),
    })
    const { delivery } = await heldReply(conversationId, { resolve: true })
    expect(await release(delivery.id)).toBe(true)
    await followUps(delivery.id)
    expect((await rowOf(conversationId)).status).toBe('resolved')
  })

  it('send and resolve still resolves when the snooze ends by itself during the hold (#254)', async () => {
    const conversationId = await newConversation({ status: 'snoozed', snoozedUntil: new Date(Date.now() - 1000) })
    const { delivery } = await heldReply(conversationId, { resolve: true })
    await runSnoozeWake()
    expect((await rowOf(conversationId)).status).toBe('open')
    expect(await release(delivery.id)).toBe(true)
    await followUps(delivery.id)
    expect((await rowOf(conversationId)).status).toBe('resolved')
  })

  it('send and resolve is skipped when a person reopened the snoozed conversation during the hold', async () => {
    const conversationId = await newConversation({ status: 'snoozed', snoozedUntil: new Date(Date.now() + 3600_000) })
    const { delivery } = await heldReply(conversationId, { resolve: true })
    await updateConversation({
      existing: await rowOf(conversationId),
      patch: { status: 'open' },
      actor: { id: ids.other, name: 'Other Agent' },
    })
    expect(await release(delivery.id)).toBe(true)
    await followUps(delivery.id)
    expect((await rowOf(conversationId)).status).toBe('open')
  })

  it('send and resolve is skipped when someone else switched the type during the hold (#243)', async () => {
    const conversationId = await newConversation()
    const { delivery } = await heldReply(conversationId, { resolve: true })
    await updateConversation({
      existing: await rowOf(conversationId),
      patch: { behaviour: 'mail' },
      actor: { id: ids.other, name: 'Other Agent' },
    })
    expect(await release(delivery.id)).toBe(true)
    await followUps(delivery.id)
    expect(await rowOf(conversationId)).toMatchObject({ status: 'open', behaviour: 'mail' })
  })

  it('send and resolve goes ahead after the type switch its sender asked for', async () => {
    const conversationId = await newConversation()
    const { delivery } = await heldReply(conversationId, { resolve: true, behaviour: 'mail' })
    expect(await release(delivery.id)).toBe(true)
    await followUps(delivery.id)
    expect(await rowOf(conversationId)).toMatchObject({ status: 'resolved', behaviour: 'mail' })
  })

  it('an author who lost access during the hold gets no claim and no resolve; the reply still goes out (#243)', async () => {
    const conversationId = await newConversation()
    const { delivery } = await heldReply(conversationId, { resolve: true })
    const mine = and(eq(member.organizationId, ids.org), eq(member.userId, ids.user))
    const [membership] = await db.select().from(member).where(mine)
    await db.delete(member).where(mine)
    try {
      expect(await release(delivery.id)).toBe(true)
      await followUps(delivery.id)
    } finally {
      await db.insert(member).values(membership!)
    }
    const row = await rowOf(conversationId)
    expect(row).toMatchObject({ status: 'open', assigneeUserId: null })
    expect(row.lastAgentReplyAt).not.toBeNull()
  })

  it('a follow-up lease is renewed only by its owner, and only its owner ends it (#243)', async () => {
    const conversationId = await newConversation()
    const { delivery } = await heldReply(conversationId)
    const leaseOf = async () => {
      const result = await db.execute<{ lease: string | null }>(
        sql`SELECT follow_up_due_at::text AS lease FROM support_outbound_delivery WHERE id = ${delivery.id}`
      )
      return result.rows[0]!.lease
    }
    const setLease = async (seconds: number) => {
      await db.execute(
        sql`UPDATE support_outbound_delivery SET follow_up_due_at = clock_timestamp() + make_interval(secs => ${seconds}) WHERE id = ${delivery.id}`
      )
      return (await leaseOf())!
    }
    const first = await setLease(1)
    const slow = holdFollowUpLease(delivery.id, first, 20)
    await wait(200)
    expect(await slow.stillOwned()).toBe(true)
    expect((await leaseOf())! > first).toBe(true)

    // Another worker took over: the slow one neither renews nor ends its attempt.
    const taken = await setLease(120)
    expect(await slow.stillOwned()).toBe(false)
    expect(await slow.finish()).toBe(false)
    expect(await leaseOf()).toBe(taken)

    const owner = holdFollowUpLease(delivery.id, taken)
    expect(await owner.finish()).toBe(true)
    expect(await leaseOf()).toBeNull()
  })

  it('no satisfaction survey goes out for a reply still held (#239)', async () => {
    const surveyId = `undo_survey_${randomUUID()}`
    // Its own customer: surveys are spaced out per contact, and other tests resolved conversations of the shared one.
    const contactId = `undo_survey_contact_${randomUUID()}`
    await db.insert(contact).values({
      id: contactId,
      projectId: ids.project,
      name: 'Surveyed',
      email: `undo-survey-${run}@example.com`,
    })
    await db.insert(csatSurvey).values({
      id: surveyId,
      projectId: ids.project,
      inboxId: ids.inbox,
      name: 'Undo survey',
      scale: 'csat_5',
      question: 'How did we do?',
      sendTrigger: 'on_resolve',
      delayMinutes: 0,
      isEnabled: true,
    })
    try {
      // Resolved without an answer; the first reply is written afterwards and still held.
      const conversationId = await newConversation({
        contactId,
        status: 'resolved',
        resolvedAt: new Date(Date.now() - 60_000),
      })
      const { delivery } = await heldReply(conversationId)
      const surveys = () => db.select().from(csatResponse).where(eq(csatResponse.conversationId, conversationId))
      await runCsatDispatchSweep()
      expect(await surveys()).toHaveLength(0)
      expect(await release(delivery.id)).toBe(true)
      await runCsatDispatchSweep()
      expect(await surveys()).toHaveLength(1)
    } finally {
      await db.delete(csatSurvey).where(eq(csatSurvey.id, surveyId))
    }
  })

  it('a type switch sent with the reply waits for the release', async () => {
    const conversationId = await newConversation()
    const { delivery } = await heldReply(conversationId, { behaviour: 'mail' })
    const switchActivity = async () =>
      (await messagesOf(conversationId)).filter((m) => m.kind === 'activity' && m.body?.toLowerCase().includes('mail'))
    expect((await rowOf(conversationId)).behaviour).toBe('helpdesk')
    expect(await switchActivity()).toHaveLength(0)

    expect(await release(delivery.id)).toBe(true)
    expect((await rowOf(conversationId)).behaviour).toBe('mail')
    expect(await switchActivity()).toHaveLength(1)
    // Its `conversation_updated` rules are a follow-up of the release.
    await followUps(delivery.id)
    const [row] = await db.select().from(supportOutboundDelivery).where(eq(supportOutboundDelivery.id, delivery.id))
    expect(row!.hold).toMatchObject({ behaviour: 'mail', switched: true })
    expect(row!.followUpDueAt).toBeNull()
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
        resolve: true,
        body: 'Our apologies for the delay',
      })
      expect(await release(delivery.id)).toBe(true)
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
      expect(await followUps(delivery.id)).toBeGreaterThanOrEqual(1)

      const tags = await db.select().from(conversationTag).where(eq(conversationTag.conversationId, conversationId))
      expect(tags.map((tag) => tag.tagId)).toEqual([ids.tag])
      expect((await rowOf(conversationId)).status).toBe('resolved')
      const runsOf = () => db.select().from(automationRuleRun).where(eq(automationRuleRun.ruleId, ruleId))
      expect(await runsOf()).toMatchObject([{ eventKey: `message_created:${messageId}`, status: 'applied' }])

      // A follow-up run again (a worker died before finishing) does not run the rule twice.
      await followUps(delivery.id)
      expect(await runsOf()).toHaveLength(1)
    } finally {
      await db.delete(automationRule).where(eq(automationRule.id, ruleId))
    }
  })

  describe('rules cut short go on where they stopped (#242)', () => {
    const NOTE = 'Automation note'
    /** A released reply with a rule on it (note, webhook, status) and a rule on the change that one makes. */
    async function withRules(body: (context: Awaited<ReturnType<typeof setUp>>) => Promise<void>) {
      const context = await setUp()
      try {
        await body(context)
      } finally {
        faults.statusErrors = 0
        await db.delete(automationRule).where(eq(automationRule.id, context.ruleId))
        await db.delete(automationRule).where(eq(automationRule.id, context.cascadeId))
      }
    }
    async function setUp() {
      const [ruleId, cascadeId] = [`undo_rule_${randomUUID()}`, `undo_rule_${randomUUID()}`]
      faults.webhookKeys.length = 0
      const base = { projectId: ids.project, inboxId: ids.inbox }
      await db.insert(automationRule).values([
        {
          ...base,
          id: ruleId,
          name: 'On reply',
          trigger: 'message_created',
          // Its own second action makes this untrue: a later attempt must not ask again.
          conditions: { all: [{ field: 'status', value: 'open' }] },
          actions: [
            { type: 'add_private_note', body: NOTE },
            { type: 'set_status', status: 'pending' },
            { type: 'call_webhook', url: 'https://hooks.example.com/reply' },
          ],
        },
        {
          ...base,
          id: cascadeId,
          name: 'On change',
          trigger: 'conversation_updated',
          conditions: { all: [{ field: 'status', value: 'pending' }] },
          actions: [{ type: 'add_tag', tagId: ids.tag }],
        },
      ])
      const conversationId = await newConversation()
      const { messageId, delivery } = await heldReply(conversationId, {})
      expect(await release(delivery.id)).toBe(true)
      const runOf = async (id: string) =>
        (await db.select().from(automationRuleRun).where(eq(automationRuleRun.ruleId, id)))[0]
      const notes = async () =>
        (
          await db
            .select({ body: conversationMessage.body })
            .from(conversationMessage)
            .where(and(eq(conversationMessage.conversationId, conversationId), eq(conversationMessage.body, NOTE)))
        ).length
      const deliveryRow = async () =>
        (await db.select().from(supportOutboundDelivery).where(eq(supportOutboundDelivery.id, delivery.id)))[0]!
      return { ruleId, cascadeId, conversationId, messageId, delivery, runOf, notes, deliveryRow }
    }

    it('an unexpected error keeps the rest for the next attempt, and nothing happens twice', async () => {
      await withRules(async ({ ruleId, cascadeId, conversationId, delivery, runOf, notes, deliveryRow }) => {
        faults.statusErrors = 1
        await followUps(delivery.id)
        expect(await runOf(ruleId)).toMatchObject({ status: 'running' })
        expect(await notes()).toBe(1)
        expect(faults.webhookKeys).toHaveLength(0)
        expect((await rowOf(conversationId)).status).toBe('open')
        const waiting = await deliveryRow()
        expect(waiting.followUpDueAt).not.toBeNull()
        expect(waiting.hold?.followUpAttempts).toBe(1)

        await followUps(delivery.id)
        expect(await runOf(ruleId)).toMatchObject({ status: 'applied', error: null })
        expect((await runOf(ruleId))!.appliedActions).toHaveLength(3)
        expect(await notes()).toBe(1)
        expect(faults.webhookKeys).toHaveLength(1)
        expect((await rowOf(conversationId)).status).toBe('pending')
        expect(await runOf(cascadeId)).toMatchObject({ status: 'applied' })
        expect((await deliveryRow()).followUpDueAt).toBeNull()
        const [rule] = await db.select().from(automationRule).where(eq(automationRule.id, ruleId))
        expect(rule!.runCount).toBe(1)
      })
    })

    it('a crash right after a webhook sends it again with the same Idempotency-Key', async () => {
      await withRules(async ({ ruleId, delivery, runOf, notes }) => {
        await followUps(delivery.id)
        const run = (await runOf(ruleId))!
        // As a crash between sending and storing leaves it.
        const results = [...run.progress!.results]
        results[2] = null
        await db
          .update(automationRuleRun)
          .set({ status: 'running', progress: { ...run.progress!, results } })
          .where(eq(automationRuleRun.id, run.id))
        await followUps(delivery.id)
        expect(faults.webhookKeys).toEqual([`${run.id}:2`, `${run.id}:2`])
        expect(await notes()).toBe(1)
        expect(await runOf(ruleId)).toMatchObject({ status: 'applied' })
      })
    })

    it('a crash before the rules its changes set off still runs those', async () => {
      await withRules(async ({ ruleId, cascadeId, conversationId, delivery, runOf, notes }) => {
        await followUps(delivery.id)
        // As a crash after the reply's rule, before the rules on its change, leaves it.
        await db.delete(automationRuleRun).where(eq(automationRuleRun.ruleId, cascadeId))
        await db.delete(conversationTag).where(eq(conversationTag.conversationId, conversationId))
        await followUps(delivery.id)
        expect(await runOf(cascadeId)).toMatchObject({ status: 'applied' })
        expect(
          await db.select().from(conversationTag).where(eq(conversationTag.conversationId, conversationId))
        ).toHaveLength(1)
        expect(await notes()).toBe(1)
        expect(await runOf(ruleId)).toMatchObject({ status: 'applied' })
      })
    })

    it('an error that never goes away is recorded on the last attempt, and the rest still runs', async () => {
      await withRules(async ({ ruleId, delivery, runOf, notes, deliveryRow }) => {
        faults.statusErrors = 100
        for (let attempt = 1; attempt < HOLD_FOLLOW_UP_MAX_ATTEMPTS; attempt++) await followUps(delivery.id)
        expect(await runOf(ruleId)).toMatchObject({ status: 'running' })
        await followUps(delivery.id)
        expect(await runOf(ruleId)).toMatchObject({ status: 'failed', error: 'Connection terminated' })
        expect(faults.webhookKeys).toHaveLength(1)
        expect(await notes()).toBe(1)
        expect((await deliveryRow()).followUpDueAt).toBeNull()
      })
    })
  })

  describe('send and resolve is skipped when its intent went stale', () => {
    const resolvedAfter = async (change: (conversationId: string) => Promise<void>) => {
      const conversationId = await newConversation()
      const { delivery } = await heldReply(conversationId, { resolve: true })
      expect(await release(delivery.id)).toBe(true)
      await change(conversationId)
      await followUps(delivery.id)
      return rowOf(conversationId)
    }
    const actor = { id: ids.other, name: 'Other Agent' }
    const patch = async (conversationId: string, value: Parameters<typeof updateConversation>[0]['patch']) => {
      await updateConversation({ existing: await rowOf(conversationId), patch: value, actor })
    }

    it('the customer wrote after the reply', async () => {
      const row = await resolvedAfter((id) => customerWrites(`orig-${id}@example.org`).then(() => undefined))
      expect(row.status).toBe('open')
    })

    it('it was moved to Trash', async () => {
      const row = await resolvedAfter((id) => patch(id, { deleted: true }))
      expect(row.status).toBe('open')
      expect(row.deletedAt).not.toBeNull()
    })

    it('it was switched to plain mail', async () => {
      const row = await resolvedAfter((id) => patch(id, { behaviour: 'mail' }))
      expect(row.status).toBe('open')
    })

    it('someone snoozed it meanwhile', async () => {
      const row = await resolvedAfter((id) =>
        patch(id, { status: 'snoozed', snoozedUntil: new Date(Date.now() + 3600_000) })
      )
      expect(row.status).toBe('snoozed')
    })

    it('it was archived meanwhile', async () => {
      const row = await resolvedAfter((id) => patch(id, { status: 'closed' }))
      expect(row.status).toBe('closed')
    })
  })
})
