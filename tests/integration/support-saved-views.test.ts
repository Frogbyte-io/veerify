import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SupportSavedView, SupportViewFilters } from '../../lib/support-saved-views'
import { db } from '../../server/database/drizzle'
import { member, user } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import {
  conversation,
  projectMailAddress,
  supportInboxMember,
  supportSavedView,
  supportTag,
} from '../../server/database/schema/support'
import { deleteOrganization, seedOrganization, seedProjectWithInbox, type SeededProject } from './helpers/sender-seed'

/** Saved Inbox views (#43) against a real database: who sees and changes them, and the filters they hold. */

const state = vi.hoisted(() => ({
  userId: '',
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  body: {} as unknown,
}))

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getRouterParam', (_event: unknown, name: string) => state.params[name])
vi.stubGlobal('getQuery', () => state.query)
vi.stubGlobal('readBody', async () => state.body)
vi.stubGlobal('createError', (input: Record<string, unknown>) =>
  Object.assign(new Error(String(input.statusMessage)), input)
)
vi.mock('~/server/utils/auth-middleware', () => ({
  requireAuth: async () => ({ user: { id: state.userId, name: 'Someone' } }),
  isCredentialPrincipal: () => false,
}))

const routes = {
  list: (await import('../../server/api/support/views/index.get')).default,
  create: (await import('../../server/api/support/views/index.post')).default,
  update: (await import('../../server/api/support/views/[id].patch')).default,
  remove: (await import('../../server/api/support/views/[id].delete')).default,
  conversations: (await import('../../server/api/support/conversations/index.get')).default,
}

async function call(
  name: keyof typeof routes,
  input: { as?: string; id?: string; query?: Record<string, string>; body?: unknown } = {}
) {
  state.userId = input.as ?? agent
  state.params = { id: input.id ?? '' }
  state.query = input.query ?? {}
  state.body = input.body ?? {}
  return (await (routes[name] as unknown as (event: never) => Promise<{ data: Record<string, any> }>)({} as never)).data
}
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error: { statusCode?: number }) => error.statusCode
  )
const create = async (input: { as?: string; name?: string; shared?: boolean; filters?: SupportViewFilters } = {}) => {
  const { as, ...rest } = input
  const body = { inboxId: own.inboxId, name: 'View', filters: { view: 'inbox' }, ...rest }
  return (await call('create', { as, body })).view as SupportSavedView
}
const names = async (as: string) =>
  ((await call('list', { as, query: { inboxId: own.inboxId } })).views as SupportSavedView[]).map((view) => view.name)

let orgId: string
let own: SeededProject
let foreign: SeededProject
let agent: string
let mate: string
let admin: string
let tagId: string
let foreignTagId: string

beforeAll(async () => {
  orgId = await seedOrganization('views')
  own = await seedProjectWithInbox(orgId, 'views', `views-${randomUUID()}@example.test`)
  foreign = await seedProjectWithInbox(orgId, 'viewsother', `views-${randomUUID()}@example.test`)
  await db
    .update(project)
    .set({ settings: { supportEnabled: true } })
    .where(inArray(project.id, [own.projectId, foreign.projectId]))
  const now = new Date()
  ;[agent, mate, admin] = ['agent', 'mate', 'admin'].map((name) => `views_${name}_${randomUUID()}`) as [
    string,
    string,
    string,
  ]
  await db
    .insert(user)
    .values(
      [agent, mate, admin].map((id) => ({ id, name: id, email: `${id}@example.com`, createdAt: now, updatedAt: now }))
    )
  await db.insert(member).values(
    [agent, mate, admin].map((userId) => ({
      id: randomUUID(),
      organizationId: orgId,
      userId,
      role: userId === admin ? 'admin' : 'member',
      createdAt: now,
    }))
  )
  await db
    .insert(supportInboxMember)
    .values(
      [agent, mate].map((userId) => ({ id: randomUUID(), inboxId: own.inboxId, userId, role: 'agent', createdAt: now }))
    )
  ;[tagId, foreignTagId] = [randomUUID(), randomUUID()]
  await db.insert(supportTag).values([
    { id: tagId, projectId: own.projectId, name: 'VIP', createdAt: now },
    { id: foreignTagId, projectId: foreign.projectId, name: 'VIP', createdAt: now },
  ])
})

afterAll(async () => {
  await deleteOrganization(orgId)
  await db.delete(user).where(inArray(user.id, [own.userId, foreign.userId, agent, mate, admin]))
})

beforeEach(async () => {
  await db.delete(supportSavedView).where(eq(supportSavedView.inboxId, own.inboxId))
})

describe('saved Inbox views (#43)', () => {
  it('are private unless shared, and listed by name', async () => {
    await create({ name: 'Zebra' })
    await create({ name: 'Apple', shared: true })
    await create({ name: 'Middle', as: mate })
    expect(await names(agent)).toEqual(['Apple', 'Zebra'])
    expect(await names(mate)).toEqual(['Apple', 'Middle'])
  })

  it('need access to the inbox', async () => {
    const outside = { inboxId: foreign.inboxId }
    expect(await status(call('list', { query: outside }))).toBe(403)
    expect(await status(call('create', { body: { ...outside, name: 'X', filters: { view: 'inbox' } } }))).toBe(403)
    const shared = await create({ shared: true })
    await db.delete(supportInboxMember).where(eq(supportInboxMember.userId, agent))
    try {
      expect(await status(call('update', { id: shared.id, body: { name: 'Y' } }))).toBe(403)
    } finally {
      await db
        .insert(supportInboxMember)
        .values({ id: randomUUID(), inboxId: own.inboxId, userId: agent, role: 'agent', createdAt: new Date() })
    }
  })

  it('are changed by their owner, and by inbox admins once shared', async () => {
    const view = await create()
    expect(view).toMatchObject({ isOwner: true, canEdit: true, shared: false })
    // Someone else's private view does not exist, not even for an admin
    expect(await status(call('update', { as: admin, id: view.id, body: { name: 'X' } }))).toBe(404)
    expect(await status(call('remove', { as: mate, id: view.id }))).toBe(404)

    await call('update', { id: view.id, body: { shared: true } })
    expect(await status(call('update', { as: mate, id: view.id, body: { name: 'X' } }))).toBe(403)
    expect(await status(call('remove', { as: mate, id: view.id }))).toBe(403)
    const renamed = (await call('update', { as: admin, id: view.id, body: { name: 'Ours' } })).view
    expect(renamed).toMatchObject({ name: 'Ours', shared: true, isOwner: false, canEdit: true })
    expect(await status(call('update', { as: admin, id: view.id, body: { shared: false } }))).toBe(403)
    expect(await status(call('remove', { as: admin, id: view.id }))).toBe(200)
    expect(await names(agent)).toEqual([])
  })

  it('refuse filters from elsewhere and forget a deleted tag', async () => {
    const save = (filters: Record<string, unknown>) =>
      status(create({ filters: { view: 'inbox', ...filters } as SupportViewFilters }))
    expect(await save({ tagId: foreignTagId })).toBe(400)
    expect(await save({ assignee: foreign.userId })).toBe(400)
    expect(await save({ view: 'nope' })).toBe(400)
    expect(await save({ search: 'text' })).toBe(400)
    const [address] = await db
      .select({ id: projectMailAddress.id })
      .from(projectMailAddress)
      .where(eq(projectMailAddress.inboxId, foreign.inboxId))
    if (address) expect(await save({ addressId: address.id })).toBe(400)

    const gone = randomUUID()
    await db.insert(supportTag).values({ id: gone, projectId: own.projectId, name: 'Gone', createdAt: new Date() })
    await create({ filters: { view: 'unassigned', tagId: gone, assignee: mate, priority: 'high', receivedDays: 7 } })
    await db.delete(supportTag).where(eq(supportTag.id, gone))
    const [view] = (await call('list', { query: { inboxId: own.inboxId } })).views
    expect(view.filters).toEqual({ view: 'unassigned', assignee: mate, priority: 'high', receivedDays: 7 })
  })

  it('stop at 50 per person', async () => {
    await db.insert(supportSavedView).values(
      Array.from({ length: 50 }, (_, index) => ({
        id: randomUUID(),
        inboxId: own.inboxId,
        ownerUserId: agent,
        name: `V${index}`,
        filters: { view: 'inbox' as const },
      }))
    )
    expect(await status(create())).toBe(409)
    expect(await status(create({ as: mate }))).toBe(200)
  })

  it('filter the list by assignee, priority and age', async () => {
    const add = async (subject: string, values: Partial<typeof conversation.$inferInsert>, daysAgo = 0) => {
      const at = new Date(Date.now() - daysAgo * 86_400_000)
      await db.insert(conversation).values({
        id: randomUUID(),
        inboxId: own.inboxId,
        projectId: own.projectId,
        contactId: own.contactId,
        displayId: Math.floor(Math.random() * 1e9),
        subject,
        status: 'open',
        createdAt: at,
        updatedAt: at,
        lastActivityAt: at,
        ...values,
      })
    }
    await add('mine', { assigneeUserId: agent, priority: 'high' })
    await add('theirs', { assigneeUserId: mate, priority: 'low' })
    await add('old', { priority: 'high' }, 10)
    await add('plain', { priority: null })
    const list = async (query: Record<string, string>) =>
      (await call('conversations', { query: { inboxId: own.inboxId, view: 'inbox', ...query } })).conversations
        .map((item: { subject: string }) => item.subject)
        .filter((subject: string) => ['mine', 'theirs', 'old', 'plain'].includes(subject))
        .sort()
    expect(await list({ assignee: 'me' })).toEqual(['mine'])
    expect(await list({ assignee: 'none' })).toEqual(['old', 'plain'])
    expect(await list({ assignee: mate })).toEqual(['theirs'])
    expect(await list({ priority: 'high' })).toEqual(['mine', 'old'])
    expect(await list({ priority: 'none' })).toEqual(['plain'])
    expect(await list({ receivedDays: '7' })).toEqual(['mine', 'plain', 'theirs'])
    expect(await list({ priority: 'high', receivedDays: '7' })).toEqual(['mine'])
    // A search leaves the view's status, not the filters
    expect(await list({ search: 'old', assignee: 'none' })).toEqual(['old'])
    expect(await list({ search: 'old', assignee: 'me' })).toEqual([])
    expect(await status(list({ priority: 'huge' }))).toBe(400)
  })
})
