import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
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
} from '../../server/database/schema/support'
import { updateConversation } from '../../server/utils/conversation-update'
import { runSnoozeWake } from '../../server/utils/support-snooze'

/** Snooze (#39): a snoozed conversation reopens by itself at its time, with the usual activity and status event. */
const run = randomUUID()
const ids = {
  org: `snooze_org_${run}`,
  project: `snooze_project_${run}`,
  inbox: `snooze_inbox_${run}`,
  user: `snooze_user_${run}`,
  contact: `snooze_contact_${run}`,
}
let displayId = 730000 + Math.floor(Math.random() * 1000)
const created: string[] = []

async function makeConversation(overrides: Partial<typeof conversation.$inferInsert> = {}) {
  const id = `snooze_conversation_${randomUUID()}`
  created.push(id)
  await db.insert(conversation).values({
    id,
    inboxId: ids.inbox,
    projectId: ids.project,
    contactId: ids.contact,
    displayId: displayId++,
    subject: 'Snooze',
    status: 'open',
    ...overrides,
  })
  return id
}

const rowOf = async (id: string) => (await db.select().from(conversation).where(eq(conversation.id, id)))[0]!

beforeAll(async () => {
  await db.insert(organization).values({ id: ids.org, name: 'Snooze Org', slug: `snooze-${run}` })
  await db.insert(project).values({ id: ids.project, name: 'Snooze', slug: `snooze-${run}`, organizationId: ids.org })
  await db.insert(user).values({ id: ids.user, name: 'Snooze Agent', email: `snooze-${run}@example.com` })
  await db.insert(supportInbox).values({
    id: ids.inbox,
    projectId: ids.project,
    name: 'Snooze Inbox',
    slug: `snooze-inbox-${run}`,
    emailAddress: `snooze-${run}@example.com`,
  })
  await db
    .insert(contact)
    .values({ id: ids.contact, projectId: ids.project, name: 'Customer', email: `snooze-c-${run}@example.com` })
})

afterAll(async () => {
  await db.delete(conversation).where(inArray(conversation.id, created))
  await db.delete(organization).where(eq(organization.id, ids.org))
  await db.delete(user).where(eq(user.id, ids.user))
})

describe('inbox snooze (real Postgres)', () => {
  it('stores the wake time, and the wake job reopens only conversations whose time has come', async () => {
    const id = await makeConversation()
    const until = new Date(Date.now() + 60_000)
    await updateConversation({
      existing: await rowOf(id),
      patch: { status: 'snoozed', snoozedUntil: until },
      actor: { id: ids.user },
    })
    expect(await rowOf(id)).toMatchObject({ status: 'snoozed', snoozedUntil: until })

    const untilReply = await makeConversation({ status: 'snoozed', snoozedUntil: null })

    // Not yet due.
    await runSnoozeWake({ now: new Date(until.getTime() - 1000) })
    expect((await rowOf(id)).status).toBe('snoozed')

    const result = await runSnoozeWake({ now: new Date(until.getTime() + 1000) })
    expect(result.woken).toBeGreaterThanOrEqual(1)
    expect(await rowOf(id)).toMatchObject({ status: 'open', snoozedUntil: null })
    // Snoozed until the customer replies: never woken by time.
    expect((await rowOf(untilReply)).status).toBe('snoozed')

    const events = await db
      .select()
      .from(conversationStatusEvent)
      .where(and(eq(conversationStatusEvent.conversationId, id), eq(conversationStatusEvent.toStatus, 'open')))
    expect(events).toHaveLength(1)
    expect(events[0]!.actorUserId).toBeNull()
    const activity = await db
      .select()
      .from(conversationMessage)
      .where(and(eq(conversationMessage.conversationId, id), eq(conversationMessage.kind, 'activity')))
    expect(activity.map((row) => row.body)).toContain('Status changed from snoozed to open.')
  })

  it('a new wake time for a conversation reopened since it was read is refused (409) and changes nothing', async () => {
    const id = await makeConversation({ status: 'snoozed', snoozedUntil: new Date(Date.now() + 60_000) })
    const stale = await rowOf(id)
    // A customer reply reopens it meanwhile.
    await db.update(conversation).set({ status: 'open', snoozedUntil: null }).where(eq(conversation.id, id))
    await expect(
      updateConversation({
        existing: stale,
        patch: { snoozedUntil: new Date(Date.now() + 3_600_000) },
        actor: { id: ids.user },
      })
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await rowOf(id)).toMatchObject({ status: 'open', snoozedUntil: null })
  })

  it('choosing Open on a conversation the wake reopened meanwhile records the reopen once', async () => {
    const until = new Date(Date.now() - 1000)
    const id = await makeConversation({ status: 'snoozed', snoozedUntil: until })
    const stale = await rowOf(id)
    await runSnoozeWake({ now: new Date() })
    const result = await updateConversation({ existing: stale, patch: { status: 'open' }, actor: { id: ids.user } })
    expect(result.changed).toBe(false)
    const events = await db
      .select()
      .from(conversationStatusEvent)
      .where(and(eq(conversationStatusEvent.conversationId, id), eq(conversationStatusEvent.toStatus, 'open')))
    expect(events).toHaveLength(1)
    expect(events[0]!.actorUserId).toBeNull()
    const activity = await db
      .select()
      .from(conversationMessage)
      .where(and(eq(conversationMessage.conversationId, id), eq(conversationMessage.kind, 'activity')))
    expect(activity.filter((row) => row.body === 'Status changed from snoozed to open.')).toHaveLength(1)
  })

  it('a conversation reopened by hand before its time is left alone, and its wake time is gone', async () => {
    const until = new Date(Date.now() + 60_000)
    const id = await makeConversation({ status: 'snoozed', snoozedUntil: until })
    await updateConversation({ existing: await rowOf(id), patch: { status: 'pending' }, actor: { id: ids.user } })
    expect(await rowOf(id)).toMatchObject({ status: 'pending', snoozedUntil: null })
    // Even once the old wake time has passed, the wake leaves it alone.
    await runSnoozeWake({ now: new Date(until.getTime() + 1000) })
    expect((await rowOf(id)).status).toBe('pending')
  })
})
