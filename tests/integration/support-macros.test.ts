import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { supportBulkUndo, type SupportBulkResult } from '../../lib/support-bulk'
import { supportMacroPatch, type SupportMacro } from '../../lib/support-macros'
import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  contact,
  conversation,
  conversationMessage,
  conversationTag,
  slaPolicy,
  slaTarget,
  supportInboxMember,
  supportOutboundDelivery,
  supportTag,
} from '../../server/database/schema/support'
import { releaseHeldReply, runHeldReplyFollowUps } from '../../server/utils/support-reply-hold'
import { deleteOrganization, seedOrganization, seedProjectWithInbox, type SeededProject } from './helpers/sender-seed'

/** Inbox macros (#41) against a real database: running one, its reply's hold, and Undo. */

const state = vi.hoisted(() => ({
  userId: '',
  key: false,
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  body: {} as unknown,
  notified: [] as { userId: string; title: string }[],
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('getQuery', () => state.query)
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId, name: 'Agent Ann' } }),
  isCredentialPrincipal: () => state.key,
}))
vi.mock('~/server/utils/support-realtime', () => ({ publishConversationEvent: async () => undefined }))
vi.mock('~/server/utils/automation-engine', () => ({
  triggerAutomationEvent: async () => undefined,
  runAutomationRules: async () => undefined,
}))
vi.mock('~/server/utils/notifications', () => ({
  notifyUser: async (userId: string, input: { title: string }) => void state.notified.push({ userId, ...input }),
}))
// Nothing is emailed: the tests release the holds themselves.
vi.mock('~/server/utils/outbound-delivery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/utils/outbound-delivery')>()),
  runOutboundDeliveryWorker: async () => ({ processed: 0 }),
}))

const routes = {
  list: (await import('../../server/api/support/macros/index.get')).default,
  create: (await import('../../server/api/support/macros/index.post')).default,
  update: (await import('../../server/api/support/macros/[id].put')).default,
  remove: (await import('../../server/api/support/macros/[id].delete')).default,
  bulk: (await import('../../server/api/support/conversations/bulk.post')).default,
  undoReplies: (await import('../../server/api/support/conversations/bulk/undo-replies.post')).default,
  reply: (await import('../../server/api/support/conversations/[id]/messages/index.post')).default,
}

const call = async (name: keyof typeof routes, body: unknown = {}, params: Record<string, string> = {}) => {
  state.body = body
  state.params = params
  return (await (routes[name] as unknown as (event: never) => Promise<{ data: Record<string, any> }>)({} as never)).data
}
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { statusCode?: number }) => error.statusCode
  )

let orgId: string
let own: SeededProject
let foreign: SeededProject
let mate: string
let tagId: string
let counter = 100

async function createMacro(input: Partial<Pick<SupportMacro, 'actions' | 'reply'>> = {}): Promise<SupportMacro> {
  const body = { projectId: own.projectId, name: `Macro ${randomUUID()}`, actions: {}, ...input }
  return (await call('create', body)).macro
}

async function addConversations(count: number, values: Partial<typeof conversation.$inferInsert> = {}, seed = own) {
  const now = new Date()
  const rows = Array.from({ length: count }, () => ({
    id: `macro_conv_${randomUUID()}`,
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
const run = async (macro: SupportMacro, ids: string[], extra = {}) =>
  (await call('bulk', { macroId: macro.id, items: items(ids), ...extra })).results as SupportBulkResult[]
const load = async (id: string) => (await db.select().from(conversation).where(eq(conversation.id, id)))[0]!
const messages = (id: string, kind: string) =>
  db
    .select()
    .from(conversationMessage)
    .where(and(eq(conversationMessage.conversationId, id), eq(conversationMessage.kind, kind)))
const activity = async (id: string) => (await messages(id, 'activity')).map((row) => row.body)
const tagged = async (id: string) =>
  (await db.select().from(conversationTag).where(eq(conversationTag.conversationId, id))).map((row) => row.tagId)

/** End the holds of these conversations' replies and run what follows them. */
async function release(ids: string[]) {
  const held = await db
    .select({ id: supportOutboundDelivery.id })
    .from(supportOutboundDelivery)
    .innerJoin(conversationMessage, eq(conversationMessage.id, supportOutboundDelivery.messageId))
    .where(and(inArray(conversationMessage.conversationId, ids), isNotNull(supportOutboundDelivery.hold)))
  for (const { id } of held) {
    await db
      .update(supportOutboundDelivery)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(supportOutboundDelivery.id, id))
    await releaseHeldReply(id)
    await db
      .update(supportOutboundDelivery)
      .set({ followUpDueAt: new Date(Date.now() - 1000) })
      .where(eq(supportOutboundDelivery.id, id))
  }
  await runHeldReplyFollowUps()
}

beforeAll(async () => {
  orgId = await seedOrganization('macro')
  own = await seedProjectWithInbox(orgId, 'macro', `macro-${randomUUID()}@example.test`)
  foreign = await seedProjectWithInbox(orgId, 'macroother', `macro-${randomUUID()}@example.test`)
  await db
    .update(project)
    .set({ settings: { supportEnabled: true } })
    .where(inArray(project.id, [own.projectId, foreign.projectId]))
  await db.update(contact).set({ name: 'Carla' }).where(eq(contact.id, own.contactId))
  mate = `macro_mate_${randomUUID()}`
  const now = new Date()
  await db.insert(user).values({ id: mate, name: 'Mate', email: `${mate}@example.com`, createdAt: now, updatedAt: now })
  await db.insert(member).values(
    [own.userId, mate].map((userId) => ({
      id: randomUUID(),
      organizationId: orgId,
      userId,
      role: 'admin',
      createdAt: now,
    }))
  )
  await db
    .insert(supportInboxMember)
    .values({ id: randomUUID(), inboxId: own.inboxId, userId: own.userId, role: 'agent', createdAt: now })
  tagId = randomUUID()
  await db.insert(supportTag).values({ id: tagId, projectId: own.projectId, name: 'VIP', createdAt: now })
  const policy = randomUUID()
  await db
    .insert(slaPolicy)
    .values({ id: policy, projectId: own.projectId, name: 'SLA', conditions: {}, escalation: {}, isDefault: true })
  await db.insert(slaTarget).values([
    { id: randomUUID(), slaPolicyId: policy, metric: 'first_response', targetMinutes: 60 },
    { id: randomUUID(), slaPolicyId: policy, metric: 'next_response', targetMinutes: 30 },
  ])
})

afterAll(async () => {
  await deleteOrganization(orgId)
  await db.delete(user).where(inArray(user.id, [own.userId, foreign.userId, mate]))
})

beforeEach(() => {
  state.userId = own.userId
  state.key = false
  state.notified = []
})

describe('managing macros', () => {
  it('creates, lists, edits and deletes one', async () => {
    const macro = await createMacro({ actions: { status: 'resolved', assignTo: mate, addTagIds: [tagId] } })
    expect(macro).toMatchObject({ assigneeName: 'Mate', tags: [{ id: tagId, name: 'VIP' }], reply: null })
    state.query = { projectId: own.projectId }
    expect((await call('list')).macros).toContainEqual(macro)

    const { macro: renamed } = await call('update', { name: 'Close it', reply: 'Bye' }, { id: macro.id })
    expect(renamed).toMatchObject({ name: 'Close it', reply: 'Bye', actions: macro.actions })
    const again = { projectId: own.projectId, name: 'close IT', actions: { status: 'open' } }
    expect(await status(call('create', again))).toBe(409)

    await call('remove', {}, { id: macro.id })
    expect(await status(call('remove', {}, { id: macro.id }))).toBe(404)
  })

  it('refuses an empty macro, other projects’ tags and people without access', async () => {
    expect(await status(createMacro())).toBe(400)
    const other = randomUUID()
    await db.insert(supportTag).values({ id: other, projectId: foreign.projectId, name: 'Theirs' })
    expect(await status(createMacro({ actions: { addTagIds: [other] } }))).toBe(400)
    expect(await status(createMacro({ actions: { assignTo: 'nobody' } }))).toBe(400)
    const macro = await createMacro({ actions: { status: 'open' } })
    state.userId = 'outsider'
    expect(await status(createMacro({ actions: { status: 'open' } }))).toBe(403)
    expect(await status(call('update', { name: 'Mine' }, { id: macro.id }))).toBe(403)
    expect(await status(call('remove', {}, { id: macro.id }))).toBe(403)
    expect(await status(run(macro, ['any']))).toBe(403)
  })
})

describe('running a macro without a reply', () => {
  it('makes every change with one activity message, notifies once, and Undo puts all of it back', async () => {
    const ids = await addConversations(3, { priority: 'low' })
    const actions = { status: 'resolved', priority: 'high', assignTo: mate, addTagIds: [tagId] } as const
    const macro = await createMacro({ actions: { ...actions, addTagIds: [tagId] } })
    const results = await run(macro, ids)
    expect(results.every((result) => result.ok && result.changed)).toBe(true)
    for (const id of ids) {
      expect(await load(id)).toMatchObject({ status: 'resolved', priority: 'high', assigneeUserId: mate })
      expect(await tagged(id)).toEqual([tagId])
      expect(await activity(id)).toEqual([
        `Ran the macro ${macro.name}: status changed from open to resolved, priority set to high, assigned to Mate, added the tag VIP.`,
      ])
      // The structured change the assignment events of connected apps are made from.
      expect((await messages(id, 'activity'))[0]!.metadata).toMatchObject({
        change: { field: 'assigneeUserId', to: mate },
      })
    }
    expect(state.notified).toHaveLength(1)
    expect(state.notified[0]).toMatchObject({ userId: mate, title: '3 conversations were assigned to you' })

    // One changed since: Undo leaves it alone.
    await db.update(conversation).set({ priority: 'urgent' }).where(eq(conversation.id, ids[2]!))
    const undo = supportBulkUndo({ patch: supportMacroPatch(macro.actions, own.userId) }, results)!
    const undone = (await call('bulk', undo)).results as SupportBulkResult[]
    expect(undone.map((result) => result.ok)).toEqual([true, true, false])
    expect(await load(ids[0]!)).toMatchObject({ status: 'open', priority: 'low', assigneeUserId: null })
    expect(await tagged(ids[0]!)).toEqual([])
    expect(await tagged(ids[2]!)).toEqual([tagId])
  })

  it('undoes a tag-only macro without touching a tag that was there before', async () => {
    const [had, new_] = await addConversations(2)
    await db.insert(conversationTag).values({ id: randomUUID(), conversationId: had!, tagId })
    const macro = await createMacro({ actions: { addTagIds: [tagId] } })
    const results = await run(macro, [had!, new_!])
    expect(results.map((result) => result.changed)).toEqual([false, true])
    expect(await activity(had!)).toEqual([])
    await call('bulk', supportBulkUndo({ patch: {} }, results))
    expect(await tagged(had!)).toEqual([tagId])
    expect(await tagged(new_!)).toEqual([])
  })

  it('reports conversations of another project and in Trash, and refuses an edited macro', async () => {
    const [ok] = await addConversations(1)
    const [trashed] = await addConversations(1, { deletedAt: new Date() })
    const [theirs] = await addConversations(1, {}, foreign)
    const macro = await createMacro({ actions: { assignTo: 'me' } })
    const results = await run(macro, [ok!, trashed!, theirs!])
    expect(results.map((result) => result.error?.statusCode)).toEqual([undefined, 409, 400])
    expect((await load(ok!)).assigneeUserId).toBe(own.userId)
    expect(state.notified).toEqual([])
    const macroUpdatedAt = new Date(0).toISOString()
    expect(await status(run(macro, [ok!], { macroUpdatedAt }))).toBe(409)
    expect(await status(run(macro, [ok!], { macroUpdatedAt: macro.updatedAt }))).toBe(200)
  })
})

describe('running a macro with a reply', () => {
  const withReply = () =>
    createMacro({
      actions: { status: 'resolved', assignTo: mate, addTagIds: [tagId] },
      reply: 'Hi {{contact.name}}, done. {{agent.name}}',
    })

  it('must be told to send it', async () => {
    const [id] = await addConversations(1)
    const macro = await withReply()
    expect(await status(run(macro, [id!]))).toBe(400)
    await run(macro, [id!], { sendReply: false })
    expect(await messages(id!, 'outgoing')).toEqual([])
    expect((await load(id!)).status).toBe('resolved')
  })

  it('holds the replies, changes nothing until they go out, then makes the changes once', async () => {
    const ids = await addConversations(2, { nextResponseDueAt: new Date(Date.now() + 3600_000) })
    const macro = await withReply()
    const results = await run(macro, ids, { sendReply: true })
    expect(results.every((result) => result.ok && result.messageId && result.undoMs! > 0)).toBe(true)
    for (const id of ids) {
      expect((await messages(id, 'outgoing')).map((row) => row.body)).toEqual(['Hi Carla, done. Agent Ann'])
      expect(await load(id)).toMatchObject({ status: 'open', assigneeUserId: null })
      expect(await activity(id)).toEqual([])
    }
    await release(ids)
    for (const id of ids) {
      const row = await load(id)
      expect(row).toMatchObject({ status: 'resolved', assigneeUserId: mate })
      expect(row.firstResponseAt).not.toBeNull()
      // Answered: adding a tag must not start a new next-reply deadline.
      expect(row.nextResponseDueAt).toBeNull()
      // No "assigned to" the sender first: the macro decides who gets it.
      expect(await activity(id)).toEqual([
        `Ran the macro ${macro.name}: status changed from open to resolved, assigned to Mate, added the tag VIP.`,
      ])
    }
    expect(state.notified.map((entry) => entry.title)).toEqual(['2 conversations were assigned to you'])
  })

  it('takes back held replies and their changes', async () => {
    const ids = await addConversations(2)
    const results = await run(await withReply(), ids, { sendReply: true })
    const held = results.map(({ conversationId, messageId }) => ({ conversationId, messageId }))
    state.userId = mate
    expect(await call('undoReplies', { items: held })).toMatchObject({ succeeded: 0, failed: 2 })
    state.userId = own.userId
    expect(await call('undoReplies', { items: held })).toMatchObject({ succeeded: 2, failed: 0 })
    await release(ids)
    for (const id of ids) {
      expect(await messages(id, 'outgoing')).toEqual([])
      expect(await load(id)).toMatchObject({ status: 'open', assigneeUserId: null })
      expect(await tagged(id)).toEqual([])
    }
  })

  it('keeps what someone else changed during the hold, and the status when the customer wrote', async () => {
    const [id] = await addConversations(1)
    const macro = await createMacro({
      actions: { status: 'resolved', priority: 'high', addTagIds: [tagId] },
      reply: 'Done',
    })
    await run(macro, [id!], { sendReply: true })
    await db.update(conversation).set({ priority: 'urgent' }).where(eq(conversation.id, id!))
    await db.insert(conversationMessage).values({
      id: randomUUID(),
      conversationId: id!,
      kind: 'incoming',
      body: 'One more thing',
      senderKind: 'contact',
      senderContactId: own.contactId,
    })
    await release([id!])
    expect(await load(id!)).toMatchObject({ status: 'open', priority: 'urgent' })
    expect(await tagged(id!)).toEqual([tagId])
  })

  it('sends an edited reply with the macro’s changes, "send and resolve" winning over its status', async () => {
    const [id] = await addConversations(1)
    const macro = await createMacro({ actions: { status: 'snoozed', addTagIds: [tagId] }, reply: 'Template' })
    const body = { kind: 'outgoing', body: 'Edited', macroId: macro.id, resolve: true }
    await call('reply', body, { id: id! })
    await release([id!])
    expect((await messages(id!, 'outgoing')).map((row) => row.body)).toEqual(['Edited'])
    expect(await load(id!)).toMatchObject({ status: 'resolved', assigneeUserId: own.userId })
    expect(await tagged(id!)).toEqual([tagId])
    expect(await status(call('reply', { kind: 'note', body: 'x', macroId: macro.id }, { id: id! }))).toBe(400)
  })

  it('with an API key sends and changes at once', async () => {
    state.key = true
    const ids = await addConversations(2)
    const results = await run(await withReply(), ids, { sendReply: true })
    expect(results.map((result) => result.undoMs)).toEqual([undefined, undefined])
    for (const id of ids) {
      expect(await load(id)).toMatchObject({ status: 'resolved', assigneeUserId: mate })
      expect(await activity(id)).toHaveLength(1)
    }
    expect(state.notified).toHaveLength(1)
  })
})
