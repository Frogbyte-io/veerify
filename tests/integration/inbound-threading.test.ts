import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { contact, conversation, conversationMessage, supportInbox } from '../../server/database/schema/support'
import { resolveThread } from '../../server/utils/inbound-threading'
import { recordProviderChannelMessageId } from '../../server/utils/outbound-delivery'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * The three resolution strategies need real rows and real joins, so they are
 * exercised here rather than against a fake transaction. Guarded like the other
 * integration suites: skips cleanly when no database is reachable.
 *
 * Calls go through `db.transaction` rather than passing `db`, so the suite
 * exercises the `tx` signature the endpoint will actually use.
 */
describe('resolveThread (real Postgres)', () => {
  const orgId = `org_thread_${randomUUID()}`
  const projectId = `project_thread_${randomUUID()}`
  const inboxId = `inbox_thread_${randomUUID()}`
  const otherInboxId = `inbox_thread_other_${randomUUID()}`
  const contactId = `contact_thread_${randomUUID()}`
  const otherContactId = `contact_thread_other_${randomUUID()}`

  const inbox = { id: inboxId, projectId }
  const now = new Date()

  /**
   * `resolveThread` takes a `tx` because the endpoint resolves inside its own
   * insert transaction (the normalized inbound contract). Call it
   * the same way here rather than passing `db`, so the test exercises the real
   * contract.
   */
  function resolve(
    message: Parameters<typeof resolveThread>[2],
    forContactId: string,
    targetInbox: { id: string; projectId: string } = inbox
  ) {
    return db.transaction((tx: Tx) => resolveThread(tx, targetInbox, message, forContactId))
  }

  // Conversation the header strategies should find.
  const threadedConversationId = `conv_thread_${randomUUID()}`
  const otherInboxConversationId = `conv_thread_other_${randomUUID()}`
  const storedMessageId = `stored-${randomUUID()}@acme.com`
  const threadRootId = `root-${randomUUID()}@acme.com`

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: 'Threading Integration Org',
      slug: `threading-org-${randomUUID()}`,
    })
    await db.insert(project).values({
      id: projectId,
      name: 'Threading Integration Project',
      slug: `threading-project-${randomUUID()}`,
      organizationId: orgId,
    })
    await db.insert(supportInbox).values([
      {
        id: inboxId,
        projectId,
        name: 'Threading Inbox',
        slug: `threading-inbox-${randomUUID()}`,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: otherInboxId,
        projectId,
        name: 'Other Threading Inbox',
        slug: `threading-inbox-other-${randomUUID()}`,
        createdAt: now,
        updatedAt: now,
      },
    ])
    await db.insert(contact).values([
      {
        id: contactId,
        projectId,
        name: 'Jane',
        email: `jane-${randomUUID()}@example.com`,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: otherContactId,
        projectId,
        name: 'Bob',
        email: `bob-${randomUUID()}@example.com`,
        createdAt: now,
        updatedAt: now,
      },
    ])

    await db.insert(conversation).values([
      {
        id: threadedConversationId,
        inboxId,
        projectId,
        contactId,
        displayId: 9001,
        subject: 'Invoice question',
        status: 'open',
        channelThreadKey: threadRootId,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: otherInboxConversationId,
        inboxId: otherInboxId,
        projectId,
        contactId,
        displayId: 9002,
        subject: 'Other inbox invoice question',
        status: 'open',
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ])

    await db.insert(conversationMessage).values([
      {
        id: `msg_thread_${randomUUID()}`,
        conversationId: threadedConversationId,
        kind: 'outgoing',
        body: 'Our reply',
        senderKind: 'agent',
        channelMessageId: storedMessageId,
        createdAt: now,
      },
      {
        id: `msg_thread_other_${randomUUID()}`,
        conversationId: otherInboxConversationId,
        kind: 'outgoing',
        body: 'Same provider ID in another inbox',
        senderKind: 'agent',
        channelMessageId: storedMessageId,
        createdAt: now,
      },
    ])
  })

  afterAll(async () => {
    // organization → project → inbox/contact/conversation → messages all cascade.
    await db.delete(organization).where(eq(organization.id, orgId))
  })

  it('matches on In-Reply-To against a stored channelMessageId', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Re: Invoice question' },
      contactId
    )

    expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'message-id' })
  })

  it('matches on a References entry when In-Reply-To is absent', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [storedMessageId], subject: 'Anything' },
      contactId
    )

    expect(result.matchedBy).toBe('message-id')
    expect(result.conversationId).toBe(threadedConversationId)
  })

  it('matches a CC participant replying, who is a different contact', async () => {
    // Header matches are deliberately not contact-scoped: a CC'd participant is
    // a different contact on the same thread.
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Re: Invoice question' },
      otherContactId
    )

    expect(result.conversationId).toBe(threadedConversationId)
  })

  it('resolves the same RFC Message-ID independently in each inbox', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Re: other invoice' },
      contactId,
      { id: otherInboxId, projectId }
    )

    expect(result).toEqual({ conversationId: otherInboxConversationId, matchedBy: 'message-id' })
  })

  it('returns an ambiguity outcome and does not fall back inside one inbox', async () => {
    const collisionConversationId = `conv_thread_collision_${randomUUID()}`
    await db.insert(conversation).values({
      id: collisionConversationId,
      inboxId,
      projectId,
      contactId,
      displayId: 9003,
      subject: 'Invoice question',
      status: 'open',
      channelThreadKey: storedMessageId,
      lastActivityAt: new Date(now.getTime() + 1),
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(conversationMessage).values({
      id: `msg_thread_collision_${randomUUID()}`,
      conversationId: collisionConversationId,
      kind: 'outgoing',
      body: 'Conflicting message identity',
      senderKind: 'agent',
      channelMessageId: storedMessageId,
      createdAt: new Date(now.getTime() + 1),
    })

    try {
      const result = await resolve(
        { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Invoice question' },
        contactId
      )

      expect(result).toMatchObject({ conversationId: null, matchedBy: 'ambiguous-message-id' })
    } finally {
      await db.delete(conversation).where(eq(conversation.id, collisionConversationId))
    }
  })

  it('falls back to the thread key when no stored message matches', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [threadRootId, 'unknown@x.com'], subject: 'Anything' },
      contactId
    )

    expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'thread-key' })
  })

  it('matches on normalized subject for the same contact', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [], subject: 'Re: invoice   QUESTION' },
      contactId
    )

    expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'subject' })
  })

  it('NEVER merges across contacts on the subject heuristic', async () => {
    // The important one. Two customers mailing "Invoice question" must not land
    // in one conversation, or each would see the other's correspondence.
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [], subject: 'Invoice question' },
      otherContactId
    )

    expect(result).toEqual({ conversationId: null, matchedBy: null })
  })

  it('does not match a different subject', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [], subject: 'Refund request' },
      contactId
    )

    expect(result.conversationId).toBeNull()
  })

  it('does not match a conversation in another inbox', async () => {
    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Re: Invoice question' },
      contactId,
      { id: `inbox_other_${randomUUID()}`, projectId }
    )

    expect(result.conversationId).toBeNull()
  })

  it('matches a snoozed conversation on subject, so the reply wakes it (#39)', async () => {
    await db.update(conversation).set({ status: 'snoozed' }).where(eq(conversation.id, threadedConversationId))

    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [], subject: 'Re: Invoice question' },
      contactId
    )
    expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'subject' })

    await db.update(conversation).set({ status: 'open' }).where(eq(conversation.id, threadedConversationId))
  })

  it('does not match a resolved conversation on subject', async () => {
    await db.update(conversation).set({ status: 'resolved' }).where(eq(conversation.id, threadedConversationId))

    const result = await resolve(
      { messageId: 'new@x.com', inReplyTo: null, references: [], subject: 'Invoice question' },
      contactId
    )
    expect(result.conversationId).toBeNull()

    // A header match still reopens it - only the weak heuristic is restricted.
    const byHeader = await resolve(
      { messageId: 'new@x.com', inReplyTo: storedMessageId, references: [], subject: 'Re: Invoice question' },
      contactId
    )
    expect(byHeader.conversationId).toBe(threadedConversationId)

    await db.update(conversation).set({ status: 'open' }).where(eq(conversation.id, threadedConversationId))
  })

  it('returns no match for a message with no headers and no subject', async () => {
    const result = await resolve({ messageId: null, inReplyTo: null, references: [], subject: null }, contactId)

    expect(result).toEqual({ conversationId: null, matchedBy: null })
  })

  describe('provider-assigned Message-IDs', () => {
    // SES (behind Frogmail) rewrites the Message-ID Veerify generated, so a
    // reply carrying only In-Reply-To references an id we never generated.
    const ownMessageId = `own-${randomUUID()}@acme.com`
    const sesMessageId = `0100019a-${randomUUID()}@email.amazonses.com`
    const sentMessageRowId = `msg_thread_provider_${randomUUID()}`

    beforeAll(async () => {
      await db.insert(conversationMessage).values({
        id: sentMessageRowId,
        conversationId: threadedConversationId,
        kind: 'outgoing',
        body: 'Reply relayed through SES',
        senderKind: 'agent',
        channelMessageId: ownMessageId,
        createdAt: now,
      })
    })

    it('stores nothing when the provider kept our Message-ID', async () => {
      expect(await recordProviderChannelMessageId(db, sentMessageRowId, `<${ownMessageId}>`)).toBe(false)

      const [row] = await db
        .select({ providerChannelMessageId: conversationMessage.providerChannelMessageId })
        .from(conversationMessage)
        .where(eq(conversationMessage.id, sentMessageRowId))
      expect(row.providerChannelMessageId).toBeNull()
    })

    it('stores a rewritten Message-ID alongside the original, once', async () => {
      expect(await recordProviderChannelMessageId(db, sentMessageRowId, `<${sesMessageId}>`)).toBe(true)
      expect(await recordProviderChannelMessageId(db, sentMessageRowId, sesMessageId)).toBe(false)

      const [row] = await db
        .select({
          channelMessageId: conversationMessage.channelMessageId,
          providerChannelMessageId: conversationMessage.providerChannelMessageId,
        })
        .from(conversationMessage)
        .where(eq(conversationMessage.id, sentMessageRowId))
      expect(row).toEqual({ channelMessageId: ownMessageId, providerChannelMessageId: sesMessageId })
    })

    it('threads a reply whose only In-Reply-To is the provider-assigned id', async () => {
      const result = await resolve(
        { messageId: 'customer-reply@x.com', inReplyTo: sesMessageId, references: [], subject: 'Unrelated subject' },
        contactId
      )

      expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'message-id' })
    })

    it('still threads on the original Message-ID', async () => {
      const result = await resolve(
        { messageId: 'customer-reply@x.com', inReplyTo: ownMessageId, references: [], subject: 'Unrelated subject' },
        contactId
      )

      expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'message-id' })
    })

    it('threads through the original id Frogmail appends to References, with no provider id stored', async () => {
      // A reply to a message whose SES id Veerify never learned: In-Reply-To
      // names only the SES id, Frogmail adds our own id after it.
      const unknownSesId = `0100019b-${randomUUID()}@email.amazonses.com`
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: unknownSesId,
          references: [unknownSesId, ownMessageId],
          subject: 'Unrelated subject',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'message-id' })
    })

    it('does not call it ambiguous when References names both ids of one stored message', async () => {
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: sesMessageId,
          references: [sesMessageId, ownMessageId],
          subject: 'Unrelated subject',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: threadedConversationId, matchedBy: 'message-id' })
    })

    it('does not thread the provider-assigned id into another inbox', async () => {
      const result = await resolve(
        { messageId: 'customer-reply@x.com', inReplyTo: sesMessageId, references: [], subject: 'Unrelated subject' },
        contactId,
        { id: otherInboxId, projectId }
      )

      expect(result.matchedBy).not.toBe('message-id')
    })
  })

  describe('several referenced ids, each naming one stored message', () => {
    // A customer reply's References legitimately names several messages we
    // stored: their own original and our reply, and Frogmail appends our
    // original id next to the SES-rewritten one. Only one id naming several
    // messages is an untrustworthy identity.
    const conversationA = `conv_thread_multi_a_${randomUUID()}`
    const conversationB = `conv_thread_multi_b_${randomUUID()}`
    const customerOriginalId = `customer-original-${randomUUID()}@customer.example`
    const ourReplyId = `our-reply-${randomUUID()}@acme.com`
    const ourReplySesId = `0100019c-${randomUUID()}@email.amazonses.com`
    const otherConversationMessageId = `other-thread-${randomUUID()}@acme.com`
    const laterOtherConversationMessageId = `other-thread-later-${randomUUID()}@acme.com`

    beforeAll(async () => {
      await db.insert(conversation).values([
        {
          id: conversationA,
          inboxId,
          projectId,
          contactId,
          displayId: 9101,
          subject: 'Shipping delay',
          status: 'open',
          lastActivityAt: now,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: conversationB,
          inboxId,
          projectId,
          contactId,
          displayId: 9102,
          subject: 'Older ticket',
          status: 'open',
          lastActivityAt: now,
          createdAt: now,
          updatedAt: now,
        },
      ])
      await db.insert(conversationMessage).values([
        {
          id: `msg_thread_multi_in_${randomUUID()}`,
          conversationId: conversationA,
          kind: 'incoming',
          body: 'Where is my order?',
          senderKind: 'contact',
          channelMessageId: customerOriginalId,
          createdAt: now,
        },
        {
          id: `msg_thread_multi_out_${randomUUID()}`,
          conversationId: conversationA,
          kind: 'outgoing',
          body: 'It ships tomorrow',
          senderKind: 'agent',
          channelMessageId: ourReplyId,
          createdAt: new Date(now.getTime() + 1),
        },
        {
          id: `msg_thread_multi_b_${randomUUID()}`,
          conversationId: conversationB,
          kind: 'outgoing',
          body: 'An older thread',
          senderKind: 'agent',
          channelMessageId: otherConversationMessageId,
          createdAt: now,
        },
        {
          id: `msg_thread_multi_b_later_${randomUUID()}`,
          conversationId: conversationB,
          kind: 'outgoing',
          body: 'A later message in the older thread',
          senderKind: 'agent',
          channelMessageId: laterOtherConversationMessageId,
          createdAt: now,
        },
      ])
    })

    it('continues the conversation when References names the customer original and our reply', async () => {
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: ourReplyId,
          references: [customerOriginalId, ourReplyId],
          subject: 'Re: Shipping delay',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: conversationA, matchedBy: 'message-id' })
    })

    it('continues the production shape: customer original, unknown SES id, our Frogmail original id', async () => {
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: ourReplySesId,
          references: [customerOriginalId, ourReplySesId, ourReplyId],
          subject: 'Re: Shipping delay',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: conversationA, matchedBy: 'message-id' })
    })

    it('continues when the SES id is stored as the provider id of our reply', async () => {
      const ourReplyRow = await db
        .select({ id: conversationMessage.id })
        .from(conversationMessage)
        .where(eq(conversationMessage.channelMessageId, ourReplyId))
      expect(await recordProviderChannelMessageId(db, ourReplyRow[0].id, ourReplySesId)).toBe(true)

      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: ourReplySesId,
          references: [customerOriginalId, ourReplySesId, ourReplyId],
          subject: 'Re: Shipping delay',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: conversationA, matchedBy: 'message-id' })
    })

    it('prefers the In-Reply-To conversation over an older References entry in another conversation', async () => {
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: ourReplyId,
          references: [otherConversationMessageId, ourReplyId],
          subject: 'Anything',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: conversationA, matchedBy: 'message-id' })
    })

    it('takes the newest matching References entry when In-Reply-To matched nothing', async () => {
      const result = await resolve(
        {
          messageId: 'customer-reply@x.com',
          inReplyTo: `unknown-${randomUUID()}@x.com`,
          references: [customerOriginalId, laterOtherConversationMessageId],
          subject: 'Anything',
        },
        contactId
      )

      expect(result).toEqual({ conversationId: conversationB, matchedBy: 'message-id' })
    })

    it('stays ambiguous when one of several referenced ids names two stored messages', async () => {
      const duplicateRowId = `msg_thread_multi_dup_${randomUUID()}`
      await db.insert(conversationMessage).values({
        id: duplicateRowId,
        conversationId: conversationA,
        kind: 'outgoing',
        body: 'Same Message-ID stored twice',
        senderKind: 'agent',
        channelMessageId: ourReplyId,
        createdAt: now,
      })

      try {
        const result = await resolve(
          {
            messageId: 'customer-reply@x.com',
            inReplyTo: ourReplyId,
            references: [customerOriginalId, ourReplyId],
            subject: 'Re: Shipping delay',
          },
          contactId
        )

        expect(result).toEqual({ conversationId: null, matchedBy: 'ambiguous-message-id' })
      } finally {
        await db.delete(conversationMessage).where(eq(conversationMessage.id, duplicateRowId))
      }
    })
  })
})
