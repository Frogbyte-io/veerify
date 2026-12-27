import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { supportBulkUndo, type SupportBulkResult } from '../../lib/support-bulk'
import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  conversation,
  conversationMessage,
  conversationStatusEvent,
  conversationTag,
  supportInboxMember,
  supportTag,
} from '../../server/database/schema/support'
import { deleteOrganization, seedOrganization, seedProjectWithInbox, type SeededProject } from './helpers/sender-seed'

/** `POST /api/support/conversations/bulk` (#44) against a real database, with the real access checks. */

const state = vi.hoisted(() => ({
  userId: '',
  params: {} as Record<string, string>,
  body: {} as unknown,
  events: [] as { conversationId: string }[],
  notified: [] as { userId: string; title: string }[],
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId, name: 'Agent' } }),
  isCredentialPrincipal: () => false,
}))
vi.mock('~/server/utils/support-realtime', () => ({
  publishConversationEvent: async (event: { conversationId: string }) => void state.events.push(event),
}))
vi.mock('~/server/utils/automation-engine', () => ({ triggerAutomationEvent: async () => undefined }))
vi.mock('~/server/utils/notifications', () => ({
  notifyUser: async (userId: string, input: { title: string }) => void state.notified.push({ userId, ...input }),
}))

const bulkHandler = (await import('../../server/api/support/conversations/bulk.post')).default
const tagAddHandler = (await import('../../server/api/support/conversations/[id]/tags/index.post')).default
const tagRemoveHandler = (await import('../../server/api/support/conversations/[id]/tags/[tagId].delete')).default

type Handler = (event: never) => Promise<{ data: Record<string, any> }>
const call = (handler: unknown, body: unknown, params: Record<string, string> = {}) => {
  state.body = body
  state.params = params
  return (handler as Handler)({} as never)
}
const bulk = async (body: unknown) =>
  (await call(bulkHandler, body)).data as { results: SupportBulkResult[]; succeeded: number; failed: number }
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { statusCode?: number }) => error.statusCode
  )

let orgId: string
let own: SeededProject
let foreign: SeededProject
let teammateId: string
let tagId: string
let foreignTagId: string
let counter = 100

async function addConversations(count: number, values: Partial<typeof conversation.$inferInsert> = {}, seed = own) {
  const now = new Date()
  const rows = Array.from({ length: count }, () => ({
    id: `bulk_conv_${randomUUID()}`,
    inboxId: seed.inboxId,
    projectId: seed.projectId,
    contactId: seed.contactId,
    displayId: ++counter,
    status: 'open',
    createdAt: now,
    updatedAt: now,
    ...values,
  }))
  await db.insert(conversation).values(rows)
  return rows.map((row) => row.id)
}
const items = (ids: string[]) => ids.map((conversationId) => ({ conversationId }))
const load = async (ids: string[]) => {
  const rows = await db.select().from(conversation).where(inArray(conversation.id, ids))
  return ids.map((id) => rows.find((row) => row.id === id)!)
}
const activity = (id: string) =>
  db
    .select({ body: conversationMessage.body })
    .from(conversationMessage)
    .where(and(eq(conversationMessage.conversationId, id), eq(conversationMessage.kind, 'activity')))

beforeAll(async () => {
  orgId = await seedOrganization('bulk')
  own = await seedProjectWithInbox(orgId, 'bulk', `bulk-${randomUUID()}@example.test`)
  foreign = await seedProjectWithInbox(orgId, 'bulkother', `bulk-${randomUUID()}@example.test`)
  await db
    .update(project)
    .set({ settings: { supportEnabled: true } })
    .where(inArray(project.id, [own.projectId, foreign.projectId]))
  teammateId = `bulk_mate_${randomUUID()}`
  const now = new Date()
  await db
    .insert(user)
    .values({ id: teammateId, name: 'Mate', email: `${teammateId}@example.com`, createdAt: now, updatedAt: now })
  await db.insert(member).values(
    [own.userId, teammateId].map((userId) => ({
      id: randomUUID(),
      organizationId: orgId,
      userId,
      role: 'member',
      createdAt: now,
    }))
  )
  // An agent of one inbox only: the other project's inbox is out of reach.
  await db
    .insert(supportInboxMember)
    .values({ id: randomUUID(), inboxId: own.inboxId, userId: own.userId, role: 'agent', createdAt: now })
  tagId = randomUUID()
  foreignTagId = randomUUID()
  await db.insert(supportTag).values([
    { id: tagId, projectId: own.projectId, name: 'VIP', createdAt: now },
    { id: foreignTagId, projectId: foreign.projectId, name: 'Other', createdAt: now },
  ])
})

afterAll(async () => {
  await deleteOrganization(orgId)
  await db.delete(user).where(inArray(user.id, [own.userId, foreign.userId, teammateId]))
})

beforeEach(() => {
  state.userId = own.userId
  state.events = []
  state.notified = []
})

describe('bulk conversation changes', () => {
  it('resolves many, with one activity message and status event each, and undoes it', async () => {
    const ids = await addConversations(9)
    const [snoozed] = await addConversations(1, { status: 'snoozed', snoozedUntil: new Date(Date.now() + 86_400_000) })
    const [already] = await addConversations(1, { status: 'resolved' })
    const all = [...ids, snoozed!, already!]
    const change = { patch: { status: 'resolved' } }
    const { results, succeeded, failed } = await bulk({ items: items(all), ...change })

    expect({ succeeded, failed }).toEqual({ succeeded: 11, failed: 0 })
    expect(results.map((result) => result.conversationId)).toEqual(all)
    expect(results.at(-1)).toMatchObject({ changed: false })
    expect((await load(all)).every((row) => row.status === 'resolved')).toBe(true)
    for (const id of ids) expect(await activity(id)).toHaveLength(1)
    expect(await activity(already!)).toHaveLength(0)
    const events = await db
      .select()
      .from(conversationStatusEvent)
      .where(inArray(conversationStatusEvent.conversationId, all))
    expect(events).toHaveLength(10)
    expect(state.events).toHaveLength(10)

    // A customer reply reopened one of them since: Undo leaves it alone.
    await db.update(conversation).set({ status: 'pending' }).where(eq(conversation.id, ids[0]!))
    const undone = await bulk(supportBulkUndo(change, JSON.parse(JSON.stringify(results))))
    expect(undone).toMatchObject({ succeeded: 9, failed: 1 })
    expect(undone.results[0]).toMatchObject({ ok: false, error: { statusCode: 409 } })
    const after = await load(all)
    expect(after[0]!.status).toBe('pending')
    expect(after[1]!.status).toBe('open')
    expect(after[9]).toMatchObject({ status: 'snoozed', snoozedUntil: expect.any(Date) })
    expect(after[10]!.status).toBe('resolved')
  })

  it('changes what the caller can reach and reports the rest', async () => {
    const [mine] = await addConversations(1)
    const [theirs] = await addConversations(1, {}, foreign)
    const { results } = await bulk({ items: items([theirs!, 'missing', mine!]), patch: { deleted: true } })
    expect(results.map((result) => (result.ok ? 200 : result.error!.statusCode))).toEqual([403, 404, 200])
    const [theirRow, myRow] = await load([theirs!, mine!])
    expect(theirRow!.deletedAt).toBeNull()
    expect(myRow!.deletedAt).not.toBeNull()
  })

  it('tells someone about several assignments once, and not at all on Undo', async () => {
    const ids = await addConversations(3)
    const change = { patch: { assigneeUserId: teammateId } }
    const { results } = await bulk({ items: items(ids), ...change })
    expect((await load(ids)).every((row) => row.assigneeUserId === teammateId)).toBe(true)
    expect(state.notified).toEqual([
      expect.objectContaining({ userId: teammateId, title: '3 conversations were assigned to you' }),
    ])

    state.notified = []
    const back = { patch: { assigneeUserId: null } }
    const cleared = await bulk({ items: items(ids), ...back })
    await bulk(supportBulkUndo(back, cleared.results))
    expect((await load(ids)).every((row) => row.assigneeUserId === teammateId)).toBe(true)
    expect(state.notified).toEqual([])
    expect(results.every((result) => result.previous?.assigneeUserId === null)).toBe(true)

    const [single] = await addConversations(1)
    await bulk({ items: items([single!]), ...change })
    expect(state.notified.map((entry) => entry.title)).toEqual([expect.stringMatching(/^Conversation #\d+ was/)])
  })

  it('refuses an assignee from outside the project', async () => {
    const [id] = await addConversations(1)
    const { results } = await bulk({ items: items([id!]), patch: { assigneeUserId: foreign.userId } })
    expect(results[0]).toMatchObject({ ok: false, error: { statusCode: 400 } })
  })

  it('adds and removes a tag, saying which changed', async () => {
    const ids = await addConversations(2)
    await db.insert(conversationTag).values({ id: randomUUID(), conversationId: ids[0]!, tagId, createdAt: new Date() })
    const added = await bulk({ items: items(ids), addTagId: tagId })
    expect(added.results.map((result) => result.changed)).toEqual([false, true])
    expect(await activity(ids[1]!)).toEqual([{ body: 'Added the tag VIP.' }])

    await bulk(supportBulkUndo({ addTagId: tagId }, added.results))
    const left = await db.select().from(conversationTag).where(inArray(conversationTag.conversationId, ids))
    expect(left.map((row) => row.conversationId)).toEqual([ids[0]])

    const other = await bulk({ items: items(ids), addTagId: foreignTagId })
    expect(other.results.every((result) => result.error?.statusCode === 400)).toBe(true)
  })

  it('refuses requests that are not one change', async () => {
    const one = [{ conversationId: 'a' }]
    const bad = [
      { items: one },
      { items: one, patch: {} },
      { items: one, patch: { openIfPast: true } },
      { items: one, patch: { spam: true }, addTagId: tagId },
      { items: one, addTagId: tagId, removeTagId: tagId },
      { items: [...one, ...one], patch: { spam: true } },
      { items: [], patch: { spam: true } },
      { items: Array.from({ length: 101 }, (_, i) => ({ conversationId: `c${i}` })), patch: { spam: true } },
    ]
    for (const body of bad) expect(await status(call(bulkHandler, body))).toBe(400)
  })
})

describe('the single tag routes', () => {
  it('still answer 409 for a tag that is there and 404 for one that is not', async () => {
    const [id] = await addConversations(1)
    const params = { id: id! }
    const added = await call(tagAddHandler, { tagId }, params)
    expect(added.data.tag).toMatchObject({ conversationId: id, tagId })
    expect(await status(call(tagAddHandler, { tagId }, params))).toBe(409)
    expect(await status(call(tagAddHandler, { tagId: foreignTagId }, params))).toBe(400)
    expect((await call(tagRemoveHandler, {}, { ...params, tagId })).data).toEqual({ deleted: true })
    expect(await status(call(tagRemoveHandler, {}, { ...params, tagId }))).toBe(404)
    expect((await activity(id!)).map((row) => row.body).sort()).toEqual(['Added the tag VIP.', 'Removed the tag VIP.'])
  })
})
