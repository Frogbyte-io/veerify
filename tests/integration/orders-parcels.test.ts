import { createHmac, randomUUID } from 'node:crypto'
import { eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeEvent {
  headers: Record<string, string>
  rawBody: Buffer
  _requestBody?: Buffer
}

vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.mock('h3', () => ({
  createError: (input: Record<string, unknown>) => Object.assign(new Error(String(input.statusMessage)), input),
  getHeaders: (event: FakeEvent) => event.headers,
  getRouterParam: () => 'mailgun',
  readRawBody: async (event: FakeEvent) => event.rawBody,
  readMultipartFormData: async () => undefined,
  setResponseStatus: () => undefined,
}))
vi.mock('~/server/utils/storage', () => ({
  getStorageProvider: () => ({ putObject: async () => undefined, deleteObject: async () => undefined }),
}))
vi.mock('~/server/utils/rate-limit', () => ({ checkRateLimit: async () => true }))
vi.mock('~/server/utils/support-realtime', () => ({ publishConversationEvent: async () => undefined }))
vi.mock('~/server/utils/automation-engine', () => ({ triggerAutomationEvent: async () => undefined }))

const SIGNING_KEY = 'integration-signing-key'
vi.stubEnv('SUPPORT_MAILGUN_SIGNING_KEY', SIGNING_KEY)
vi.stubEnv('TRACK17_API_KEY', '')
vi.mock('~/server/utils/web-push', () => ({ sendPushToUser: async () => undefined }))

const { db } = await import('../../server/database/drizzle')
const { member, organization, user } = await import('../../server/database/schema/auth')
const { project } = await import('../../server/database/schema/feedback')
const { orderItem, orderPurchase, orderShipment } = await import('../../server/database/schema/orders')
const { notification } = await import('../../server/database/schema/notifications')
const { conversation, supportEmailEvent, supportInbox, projectMailAddress } =
  await import('../../server/database/schema/support')
const handler = (await import('../../server/api/support/inbound/[provider].post')).default as unknown as (
  event: FakeEvent
) => Promise<{ data: { accepted: boolean; reason?: string; conversationId?: string } }>

const { applyOrderBulk } = await import('../../server/services/orders/items')
const { addShipment, listPurchases, requirePurchase, requirePurchaseOfItem, setPurchaseNumber, updateShipment } =
  await import('../../server/services/orders/shipments')
const { runOrderTracking } = await import('../../server/services/orders/tracking')

describe('orders: parcels, tracking and the orders email address (real Postgres)', () => {
  const runId = randomUUID().slice(0, 8)
  const orgId = `org_op_${runId}`
  const userId = `user_op_${runId}`
  const outsider = `user_out_${runId}`
  const projectA = `project_op_a_${runId}`
  const projectB = `project_op_b_${runId}`
  const inboxId = `inbox_op_${runId}`
  const address = `orders-${runId}@op.example.test`
  const now = new Date()
  let seq = 0

  async function item(projectId: string, storeKey: string) {
    const id = `item_${runId}_${(seq += 1)}`
    await db.insert(orderItem).values({ id, projectId, name: `Thing ${seq}`, storeKey, requestedByUserId: userId })
    return id
  }
  async function ordered(storeKey: string, orderNumber: string | null, projects = [projectA]) {
    const ids: string[] = []
    for (const projectId of projects) ids.push(await item(projectId, storeKey))
    const results = await applyOrderBulk(userId, { ids, action: 'ordered', orderNumber })
    return { ids, orderId: results[0]!.item!.orderId! }
  }
  const status = async (id: string) => (await db.select().from(orderItem).where(eq(orderItem.id, id)))[0]!.status
  const parcels = (orderId: string) => db.select().from(orderShipment).where(eq(orderShipment.orderId, orderId))

  function mail(input: { from: string; subject: string; text: string; recipient?: string }): FakeEvent {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const token = randomUUID().replace(/-/g, '')
    const signature = createHmac('sha256', SIGNING_KEY)
      .update(timestamp + token)
      .digest('hex')
    const id = `<op-${(seq += 1)}-${runId}@example.test>`
    const payload = {
      timestamp,
      token,
      signature,
      'Message-Id': id,
      from: input.from,
      recipient: input.recipient ?? address,
      To: input.recipient ?? address,
      subject: input.subject,
      'body-plain': input.text,
      'message-headers': JSON.stringify([
        ['Message-Id', id],
        ['Auto-Submitted', 'auto-generated'],
      ]),
    }
    return { headers: { 'content-type': 'application/json' }, rawBody: Buffer.from(JSON.stringify(payload)) }
  }
  const conversationOf = async (id: string | undefined) =>
    (await db.select().from(conversation).where(eq(conversation.id, id!)))[0]!

  beforeAll(async () => {
    await db.insert(user).values([
      {
        id: userId,
        name: 'Buyer',
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: outsider,
        name: 'Out',
        email: `${outsider}@example.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    ])
    await db.insert(organization).values({ id: orgId, name: 'Orders Org', slug: `orders-org-${runId}` })
    await db.insert(member).values({ id: `m_${runId}`, organizationId: orgId, userId, role: 'owner', createdAt: now })
    await db.insert(project).values(
      [projectA, projectB].map((id) => ({
        id,
        name: id,
        slug: id.replaceAll('_', '-'),
        organizationId: orgId,
        settings: { supportEnabled: true, ordersEnabled: true },
      }))
    )
    await db
      .insert(supportInbox)
      .values({ id: inboxId, projectId: projectA, name: 'In', slug: `op-${runId}`, createdAt: now, updatedAt: now })
    await db
      .insert(projectMailAddress)
      .values({ id: `addr_${runId}`, inboxId, projectId: projectA, address, behaviour: 'orders' })
  })

  beforeEach(async () => {
    vi.unstubAllGlobals()
    vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
    vi.stubEnv('TRACK17_API_KEY', '')
    await db.delete(orderPurchase).where(eq(orderPurchase.organizationId, orgId))
    await db.delete(orderItem).where(inArray(orderItem.projectId, [projectA, projectB]))
  })

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, orgId))
    await db.delete(user).where(inArray(user.id, [userId, outsider]))
    await db.delete(supportEmailEvent).where(like(supportEmailEvent.providerEventId, `%${runId}%`))
  })

  it('makes one order per store, across projects, and drops an order without items', async () => {
    const a = await item(projectA, 'elecrow.com')
    const b = await item(projectB, 'elecrow.com')
    const c = await item(projectB, 'digikey.no')
    const results = await applyOrderBulk(userId, { ids: [a, b, c], action: 'ordered', orderNumber: 'X-1001' })
    const [one, two, three] = results.map((result) => result.item!.orderId)
    expect(one).toBeTruthy()
    expect(two).toBe(one)
    expect(three).not.toBe(one)

    await applyOrderBulk(userId, { ids: [a], action: 'wanted' })
    expect(await db.$count(orderPurchase, eq(orderPurchase.organizationId, orgId))).toBe(2)
    await applyOrderBulk(userId, { ids: [b], action: 'delete' })
    expect(await db.$count(orderPurchase, eq(orderPurchase.organizationId, orgId))).toBe(1)
  })

  it('receives an item when its last parcel is, and only for people of the order', async () => {
    const { ids, orderId } = await ordered('elecrow.com', null, [projectA, projectB])
    await expect(requirePurchase(orderId, outsider)).rejects.toMatchObject({ statusCode: 404 })
    await expect(requirePurchaseOfItem(ids[0]!, outsider)).rejects.toMatchObject({ statusCode: 404 })

    const both = await addShipment(orderId, userId, { tracking: 'RR123456789NO' })
    const second = await addShipment(orderId, userId, { tracking: '1Z999AA10123456784', itemIds: [ids[1]!] })
    expect(both.carrier).toBe('bring')
    await expect(addShipment(orderId, userId, { tracking: 'RR 123 456 789 NO' })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(addShipment(orderId, userId, { tracking: 'RR123456780NO', itemIds: ['nope'] })).rejects.toMatchObject({
      statusCode: 400,
    })

    await updateShipment(both, { delivered: true })
    expect([await status(ids[0]!), await status(ids[1]!)]).toEqual(['received', 'ordered'])
    await updateShipment(second, { delivered: true })
    expect(await status(ids[1]!)).toBe('received')
    // Relabelling a received parcel does not start it again
    expect(await updateShipment((await parcels(orderId))[0]!, { carrier: 'dhl' })).toMatchObject({
      carrier: 'dhl',
      status: 'delivered',
    })
    // Only the items the viewer sees
    const [seen] = await listPurchases([{ id: ids[0]!, orderId }])
    expect(seen!.shipments[1]!.itemIds).toEqual([])
  })

  it('gives an item ordered before orders existed one when a parcel is added', async () => {
    const id = await item(projectA, 'elecrow.com')
    await expect(requirePurchaseOfItem(id, userId)).rejects.toMatchObject({ statusCode: 400 })
    await db.update(orderItem).set({ status: 'ordered', orderNumber: 'OLD-77' }).where(eq(orderItem.id, id))
    const { orderId } = await requirePurchaseOfItem(id, userId)
    expect(await requirePurchaseOfItem(id, userId)).toEqual({ orderId })
    await setPurchaseNumber(orderId, 'NEW-78')
    expect((await db.select().from(orderItem).where(eq(orderItem.id, id)))[0]!.orderNumber).toBe('NEW-78')
  })

  it('registers a parcel once, follows it, and tells people when it is delivered', async () => {
    const { ids, orderId } = await ordered('elecrow.com', null)
    const parcel = await addShipment(orderId, userId, { tracking: 'RR123456785NO' })
    const refused = await addShipment(orderId, userId, { tracking: '99999999', itemIds: ids })
    const calls: { path: string; numbers: string[] }[] = []
    let state = 'InTransit'
    vi.stubEnv('TRACK17_API_KEY', 'test')
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      const path = url.split('/').pop()!
      const sent = JSON.parse(init.body) as { number: string; carrier?: number }[]
      calls.push({ path, numbers: sent.map((entry) => entry.number) })
      const accepted = sent.filter((entry) => entry.number !== '99999999')
      return Response.json({
        code: 0,
        data: {
          accepted: accepted.map((entry) => ({
            number: entry.number,
            carrier: 100423,
            ...(path === 'gettrackinfo'
              ? {
                  track_info: {
                    latest_status: { status: state },
                    latest_event: { time_iso: '2026-12-20T10:00:00+01:00' },
                    tracking: {
                      providers: [
                        { events: [{ time_iso: '2026-12-20T10:00:00+01:00', description: state, location: 'Oslo' }] },
                      ],
                    },
                  },
                }
              : {}),
          })),
          rejected: sent
            .filter((entry) => entry.number === '99999999')
            .map((entry) => ({ number: entry.number, error: { code: -18019903, message: 'no carrier' } })),
        },
      })
    })
    const due = () =>
      db
        .update(orderShipment)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(orderShipment.id, parcel.id))

    await runOrderTracking()
    const rows = Object.fromEntries((await parcels(orderId)).map((row) => [row.id, row]))
    expect(rows[parcel.id]).toMatchObject({ trackingState: 'live', providerCarrier: 100423 })
    expect(rows[refused.id]).toMatchObject({ trackingState: 'stopped' })
    expect(rows[refused.id]!.trackingError).toContain('carrier')
    // Not due again yet, and never registered twice
    await runOrderTracking()
    expect(calls).toHaveLength(1)

    await due()
    await runOrderTracking()
    expect((await parcels(orderId)).find((row) => row.id === parcel.id)).toMatchObject({ status: 'in_transit' })
    expect(await status(ids[0]!)).toBe('ordered')

    await updateShipment(refused, { delivered: true })
    state = 'Delivered'
    await due()
    await runOrderTracking()
    expect(await status(ids[0]!)).toBe('received')
    expect(calls.map((call) => call.path)).toEqual(['register', 'gettrackinfo', 'gettrackinfo'])
    const told = await db.select().from(notification).where(eq(notification.userId, userId))
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ type: 'order_update', link: `/orders?item=${ids[0]}` })
    // Received: nothing left to ask about
    await due()
    await runOrderTracking()
    expect(calls).toHaveLength(3)
  })

  it('keeps a parcel usable while the provider refuses or fails', async () => {
    const { orderId } = await ordered('elecrow.com', null)
    await addShipment(orderId, userId, { tracking: 'RR123456785NO' })
    vi.stubEnv('TRACK17_API_KEY', 'test')
    vi.stubGlobal('fetch', async () => new Response('down', { status: 500 }))
    await expect(runOrderTracking()).rejects.toThrow('500')
    const [row] = await parcels(orderId)
    expect(row).toMatchObject({ trackingState: 'new', status: 'pending' })
    expect(row!.nextCheckAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('files a shipping email with its order: by number, across projects, and quietly', async () => {
    const { ids, orderId } = await ordered('elecrow.com', '#302-4418867', [projectB])
    await ordered('elecrow.com', '#302-9999999')
    const { data } = await handler(
      mail({
        from: 'Elecrow <no-reply@elecrow.com>',
        subject: 'Your order 302-4418867 has shipped',
        text: 'Follow it: https://sporing.posten.no/sporing/RR123456785NO',
      })
    )
    expect((await parcels(orderId)).map((row) => [row.trackingNumber, row.carrier, row.source])).toEqual([
      ['RR123456785NO', 'bring', 'email'],
    ])
    expect(await status(ids[0]!)).toBe('ordered')
    expect(await conversationOf(data.conversationId)).toMatchObject({ status: 'resolved', behaviour: 'mail' })

    // The carrier's own email names only the parcel
    const again = await handler(
      mail({ from: 'noreply@posten.no', subject: 'On its way', text: 'Sporingsnummer: RR123456785NO' })
    )
    expect(await parcels(orderId)).toHaveLength(1)
    expect((await conversationOf(again.data.conversationId)).status).toBe('resolved')
  })

  it('matches a forwarded email to the only open order of its store', async () => {
    const { orderId } = await ordered('elecrow.com', null)
    await handler(
      mail({
        from: 'Buyer <buyer@example.test>',
        subject: 'Fwd: Shipped',
        text: '---------- Forwarded message ---------\nFrom: Elecrow <service@mail.elecrow.com>\n\nTracking number: 1Z999AA10123456784',
      })
    )
    expect(await parcels(orderId)).toHaveLength(1)
  })

  it('leaves an email open when no single order fits', async () => {
    const one = await ordered('elecrow.com', null)
    const two = await ordered('elecrow.com', null)
    const text = 'Tracking number: 1Z999AA10123456784'
    const ambiguous = await handler(mail({ from: 'no-reply@elecrow.com', subject: 'Shipped', text }))
    const unknown = await handler(mail({ from: 'no-reply@other.example', subject: 'Shipped', text }))
    for (const { data } of [ambiguous, unknown]) {
      expect((await conversationOf(data.conversationId)).status).toBe('open')
    }
    expect([...(await parcels(one.orderId)), ...(await parcels(two.orderId))]).toHaveLength(0)
  })
})
