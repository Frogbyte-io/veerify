import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// The smallest supported pool: releasing a held reply holds a transaction and must never need a second connection.
process.env.PG_POOL_MAX = '1'

const { eq } = await import('drizzle-orm')
const { db } = await import('../../server/database/drizzle')
const { member, organization } = await import('../../server/database/schema/auth')
const { project } = await import('../../server/database/schema/feedback')
const support = await import('../../server/database/schema/support')
const { user } = await import('../../server/database/schema/auth')
const { commitMessageWithAttachments } = await import('../../server/utils/support-attachment-finalization')
const { releaseHeldReply } = await import('../../server/utils/support-reply-hold')

// A release that waits for a second connection gives up after this instead of waiting for ever (test-local).
const CHECKOUT_TIMEOUT_MS = 2_000
const pool = (db as unknown as { $client: { options: { connectionTimeoutMillis?: number } } }).$client
const previousCheckoutTimeout = pool.options.connectionTimeoutMillis

const run = randomUUID()
const ids = {
  org: `hold_pool_org_${run}`,
  project: `hold_pool_project_${run}`,
  inbox: `hold_pool_inbox_${run}`,
  user: `hold_pool_user_${run}`,
  contact: `hold_pool_contact_${run}`,
  conversation: `hold_pool_conversation_${run}`,
  sla: `hold_pool_sla_${run}`,
}

describe('releasing a held reply with a pool of one connection (real Postgres)', () => {
  beforeAll(async () => {
    pool.options.connectionTimeoutMillis = CHECKOUT_TIMEOUT_MS
    await db.insert(organization).values({ id: ids.org, name: 'Hold pool', slug: `hold-pool-${run}` })
    await db.insert(project).values({
      id: ids.project,
      name: 'Hold pool',
      slug: `hold-pool-${run}`,
      organizationId: ids.org,
      settings: { supportEnabled: true },
    })
    await db.insert(user).values({ id: ids.user, name: 'Agent', email: `hold-pool-${run}@example.com` })
    // The auto-claim checks that the author can still open the inbox, in the release's transaction.
    await db.insert(member).values({
      id: `hold_pool_member_${run}`,
      organizationId: ids.org,
      userId: ids.user,
      role: 'admin',
      createdAt: new Date(),
    })
    await db.insert(support.supportInbox).values({
      id: ids.inbox,
      projectId: ids.project,
      name: 'Hold pool',
      slug: `hold-pool-${run}`,
      emailAddress: `hold-pool-${run}@example.com`,
    })
    await db
      .insert(support.contact)
      .values({ id: ids.contact, projectId: ids.project, name: 'Customer', email: `hold-pool-c-${run}@example.com` })
    // An SLA policy, so the switch to a support case reads it.
    await db.insert(support.slaPolicy).values({
      id: ids.sla,
      projectId: ids.project,
      name: 'Default',
      conditions: {},
      escalation: {},
      isDefault: true,
    })
    await db
      .insert(support.slaTarget)
      .values({ id: `${ids.sla}_first`, slaPolicyId: ids.sla, metric: 'first_response', targetMinutes: 60 })
    await db.insert(support.conversation).values({
      id: ids.conversation,
      inboxId: ids.inbox,
      projectId: ids.project,
      contactId: ids.contact,
      displayId: 1,
      subject: 'Pool of one',
      status: 'open',
      behaviour: 'mail',
    })
  })

  afterAll(async () => {
    pool.options.connectionTimeoutMillis = previousCheckoutTimeout
    await db.delete(organization).where(eq(organization.id, ids.org))
    await db.delete(user).where(eq(user.id, ids.user))
  })

  it('applies the reply and its switch to a support case without a second connection', async () => {
    const [existing] = await db.select().from(support.conversation).where(eq(support.conversation.id, ids.conversation))
    const messageId = `hold_pool_message_${randomUUID()}`
    await commitMessageWithAttachments({
      reservation: [],
      conversationId: ids.conversation,
      userId: ids.user,
      existingConversation: existing!,
      outgoing: {
        channelMessageId: `${messageId}@example.com`,
        inReplyTo: null,
        referencesForStorage: null,
        deliveryPayload: { to: 'customer@example.com', subject: 'Re: Pool of one' },
      },
      holdForUndo: { ms: 20_000, resolve: false, automation: false, behaviour: 'helpdesk' },
      message: {
        id: messageId,
        kind: 'outgoing',
        body: 'Reply',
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
      .from(support.supportOutboundDelivery)
      .where(eq(support.supportOutboundDelivery.messageId, messageId))
    await db
      .update(support.supportOutboundDelivery)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(support.supportOutboundDelivery.id, delivery!.id))

    expect(await releaseHeldReply(delivery!.id)).toBe(true)
    const [after] = await db.select().from(support.conversation).where(eq(support.conversation.id, ids.conversation))
    expect(after).toMatchObject({ behaviour: 'helpdesk', slaPolicyId: ids.sla, assigneeUserId: ids.user })
  })
})
