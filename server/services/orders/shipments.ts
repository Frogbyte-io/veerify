/**
 * Orders placed at a store and their parcels (#302). An order can hold items of several projects of a workspace:
 * whoever can open one of those projects (with Orders on) sees the order and changes its parcels.
 */
import { and, eq, inArray, notExists, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  carrierCode,
  carrierName,
  itemArrived,
  ORDER_CARRIER_KEYS,
  parseTrackingInput,
  trackingUrl,
  type OrderPurchase,
  type OrderShipment,
  type ShipmentStatus,
  type TrackingInput,
} from '~/lib/order-tracking'
import { ORDER_BULK_MAX, storeName } from '~/lib/orders'
import { db } from '~/server/database/drizzle'
import { orderItem, orderPurchase, orderShipment } from '~/server/database/schema/orders'
import { notifyUser } from '~/server/utils/notifications'
import { ordersEnabled, ordersInvalid, ordersNotFound } from '~/server/utils/orders-access'
import { getProjectById, resolveProjectRole } from '~/server/utils/project-access'

export type OrdersTx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type ItemRow = typeof orderItem.$inferSelect
export type ShipmentRow = typeof orderShipment.$inferSelect

export const SHIPMENTS_PER_ORDER_MAX = 30

// Orders

/** Puts newly ordered items into one order per store. Returns the order of each item. */
export async function purchasesForItems(tx: OrdersTx, items: ItemRow[]): Promise<Map<string, string>> {
  const orderOf = new Map<string, string>()
  const organizations = new Map<string, string>()
  for (const projectId of new Set(items.map((item) => item.projectId))) {
    const project = await getProjectById(projectId)
    if (project) organizations.set(projectId, project.organizationId)
  }
  const groups = new Map<string, ItemRow[]>()
  for (const item of items) {
    const organizationId = organizations.get(item.projectId)
    if (!organizationId) continue
    const key = JSON.stringify([organizationId, item.storeKey])
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  for (const group of groups.values()) {
    const first = group[0]!
    const same = <K extends 'addressId' | 'payerId'>(key: K) =>
      group.every((item) => item[key] === first[key]) ? first[key] : null
    const id = crypto.randomUUID()
    await tx.insert(orderPurchase).values({
      id,
      organizationId: organizations.get(first.projectId)!,
      storeKey: first.storeKey,
      orderNumber: first.orderNumber,
      orderedByUserId: first.orderedByUserId,
      orderedAt: first.orderedAt ?? new Date(),
      addressId: same('addressId'),
      payerId: same('payerId'),
    })
    const ids = group.map((item) => item.id)
    await tx.update(orderItem).set({ orderId: id }).where(inArray(orderItem.id, ids))
    for (const itemId of ids) orderOf.set(itemId, id)
  }
  return orderOf
}

export async function deleteEmptyPurchases(tx: OrdersTx, orderIds: (string | null)[]) {
  const ids = [...new Set(orderIds.filter((id): id is string => Boolean(id)))]
  if (!ids.length) return
  await tx.delete(orderPurchase).where(
    and(
      inArray(orderPurchase.id, ids),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(orderItem)
          .where(eq(orderItem.orderId, orderPurchase.id))
      )
    )
  )
}

export function toShipment(row: ShipmentRow, visibleItemIds?: ReadonlySet<string>): OrderShipment {
  return {
    id: row.id,
    trackingNumber: row.trackingNumber,
    carrier: row.carrier,
    carrierName: carrierName(row.carrier),
    url: trackingUrl(row.carrier, row.trackingNumber),
    itemIds: row.itemIds && visibleItemIds ? row.itemIds.filter((id) => visibleItemIds.has(id)) : row.itemIds,
    status: row.status,
    events: row.events,
    expectedAt: row.expectedAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    source: row.source === 'email' ? 'email' : 'manual',
    trackingState: row.trackingState as OrderShipment['trackingState'],
    trackingError: row.trackingError,
  }
}

/** Orders with their parcels, for items the caller already sees. */
export async function listPurchases(items: { id: string; orderId: string | null }[]): Promise<OrderPurchase[]> {
  const ids = [...new Set(items.map((item) => item.orderId).filter((id): id is string => Boolean(id)))]
  if (!ids.length) return []
  const [orders, shipments] = await Promise.all([
    db.select().from(orderPurchase).where(inArray(orderPurchase.id, ids)),
    db.select().from(orderShipment).where(inArray(orderShipment.orderId, ids)).orderBy(orderShipment.createdAt),
  ])
  const visible = new Set(items.map((item) => item.id))
  return orders.map((order) => ({
    id: order.id,
    storeKey: order.storeKey,
    orderNumber: order.orderNumber,
    orderedAt: order.orderedAt.toISOString(),
    orderedByUserId: order.orderedByUserId,
    addressId: order.addressId,
    payerId: order.payerId,
    shipments: shipments.filter((row) => row.orderId === order.id).map((row) => toShipment(row, visible)),
  }))
}

// Access

async function openItems(rows: ItemRow[], userId: string): Promise<ItemRow[]> {
  const open = new Map<string, boolean>()
  for (const projectId of new Set(rows.map((row) => row.projectId))) {
    const project = await getProjectById(projectId)
    const role = project ? await resolveProjectRole(project, userId) : null
    open.set(projectId, Boolean(role && ordersEnabled(project!.settings)))
  }
  return rows.filter((row) => open.get(row.projectId))
}

/** The order's items the user can open; 404 when there are none, like an order that does not exist. */
export async function requirePurchase(orderId: string, userId: string): Promise<ItemRow[]> {
  const items = await openItems(await db.select().from(orderItem).where(eq(orderItem.orderId, orderId)), userId)
  if (!items.length) ordersNotFound('Order not found')
  return items
}

export async function requireShipment(shipmentId: string, userId: string) {
  const [shipment] = await db.select().from(orderShipment).where(eq(orderShipment.id, shipmentId)).limit(1)
  if (!shipment) ordersNotFound('Shipment not found')
  return { shipment, items: await requirePurchase(shipment.orderId, userId) }
}

/** The order of an ordered item, created now for one that was ordered before orders existed. */
export async function requirePurchaseOfItem(itemId: string, userId: string): Promise<{ orderId: string }> {
  const rows = await db.select().from(orderItem).where(eq(orderItem.id, itemId))
  const [item] = await openItems(rows, userId)
  if (!item) ordersNotFound('Item not found')
  if (item.orderId) return { orderId: item.orderId }
  if (item.status === 'wanted') ordersInvalid('Mark the item ordered first')
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orderItem).where(eq(orderItem.id, itemId)).for('update')
    if (!locked) ordersNotFound('Item not found')
    if (locked.orderId) return { orderId: locked.orderId }
    const orderId = (await purchasesForItems(tx, [locked])).get(itemId)
    if (!orderId) ordersNotFound('Item not found')
    return { orderId }
  })
}

export const purchaseUpdateSchema = z.object({ orderNumber: z.string().trim().max(120).nullable() })

export async function setPurchaseNumber(orderId: string, orderNumber: string | null) {
  await db.transaction(async (tx) => {
    await tx
      .update(orderPurchase)
      .set({ orderNumber: orderNumber || null })
      .where(eq(orderPurchase.id, orderId))
    await tx
      .update(orderItem)
      .set({ orderNumber: orderNumber || null, updatedAt: new Date() })
      .where(eq(orderItem.orderId, orderId))
  })
}

// Parcels

const itemIdsSchema = z.array(z.string().min(1)).min(1).max(ORDER_BULK_MAX).nullable().optional()
const carrierSchema = z.enum(ORDER_CARRIER_KEYS).nullable().optional()

export const shipmentCreateSchema = z.object({
  tracking: z.string().trim().min(1).max(2000),
  carrier: carrierSchema,
  itemIds: itemIdsSchema,
})
export const shipmentUpdateSchema = z.object({
  carrier: carrierSchema,
  itemIds: itemIdsSchema,
  /** A person has it: stops live tracking. */
  delivered: z.literal(true).optional(),
})

export function trackingFromInput(input: { tracking: string; carrier?: string | null }): TrackingInput {
  const parsed = parseTrackingInput(input.tracking)
  if (!parsed) ordersInvalid("That is not a tracking number or a carrier's tracking link")
  return { number: parsed.number, carrier: input.carrier === undefined ? parsed.carrier : input.carrier }
}

async function assertItemsOfOrder(orderId: string, itemIds: string[] | null | undefined) {
  if (!itemIds) return
  const rows = await db
    .select({ id: orderItem.id })
    .from(orderItem)
    .where(and(eq(orderItem.orderId, orderId), inArray(orderItem.id, itemIds)))
  if (rows.length !== new Set(itemIds).size) ordersInvalid('A parcel can only have items of its order')
}

/** Adds parcels; a number the order already has is left as it is. Returns the new rows. */
export async function insertShipments(
  tx: OrdersTx | typeof db,
  orderId: string,
  tracking: TrackingInput[],
  values: { source: 'manual' | 'email'; itemIds?: string[] | null; userId?: string | null }
): Promise<ShipmentRow[]> {
  if (!tracking.length) return []
  return tx
    .insert(orderShipment)
    .values(
      tracking.map((entry) => ({
        id: crypto.randomUUID(),
        orderId,
        trackingNumber: entry.number,
        carrier: entry.carrier,
        itemIds: values.itemIds ?? null,
        source: values.source,
        createdByUserId: values.userId ?? null,
      }))
    )
    .onConflictDoNothing({ target: [orderShipment.orderId, orderShipment.trackingNumber] })
    .returning()
}

export async function addShipment(orderId: string, userId: string, input: z.infer<typeof shipmentCreateSchema>) {
  const tracking = trackingFromInput(input)
  await assertItemsOfOrder(orderId, input.itemIds)
  const count = await db.$count(orderShipment, eq(orderShipment.orderId, orderId))
  if (count >= SHIPMENTS_PER_ORDER_MAX) ordersInvalid(`An order can have up to ${SHIPMENTS_PER_ORDER_MAX} parcels`)
  const [row] = await insertShipments(db, orderId, [tracking], { source: 'manual', itemIds: input.itemIds, userId })
  if (!row) ordersInvalid('This order already has that tracking number')
  return row
}

const lockPurchase = (tx: OrdersTx, orderId: string) =>
  tx.select({ id: orderPurchase.id }).from(orderPurchase).where(eq(orderPurchase.id, orderId)).for('update')

/** Ordered items whose every parcel is delivered become received. Needs the order's lock. */
async function receiveArrived(tx: OrdersTx, orderId: string) {
  const [items, parcels] = [
    await tx
      .select({ id: orderItem.id })
      .from(orderItem)
      .where(and(eq(orderItem.orderId, orderId), eq(orderItem.status, 'ordered'))),
    await tx.select().from(orderShipment).where(eq(orderShipment.orderId, orderId)),
  ]
  const arrived = items.map((item) => item.id).filter((id) => itemArrived(parcels, id))
  if (!arrived.length) return
  const now = new Date()
  await tx
    .update(orderItem)
    .set({ status: 'received', receivedAt: now, updatedAt: now })
    .where(inArray(orderItem.id, arrived))
}

export async function updateShipment(shipment: ShipmentRow, input: z.infer<typeof shipmentUpdateSchema>) {
  await assertItemsOfOrder(shipment.orderId, input.itemIds)
  const newCarrier = input.carrier !== undefined && input.carrier !== shipment.carrier
  return db.transaction(async (tx) => {
    await lockPurchase(tx, shipment.orderId)
    const [row] = await tx
      .update(orderShipment)
      .set({
        ...(input.itemIds !== undefined ? { itemIds: input.itemIds } : {}),
        ...(newCarrier
          ? {
              carrier: input.carrier,
              // Another carrier's news does not count: ask again, unless someone already has the parcel
              ...(shipment.status === 'delivered' ||
              (shipment.providerCarrier !== null &&
                shipment.providerCarrier === carrierCode(input.carrier, shipment.trackingNumber))
                ? {}
                : {
                    trackingState: 'new',
                    trackingError: null,
                    providerCarrier: null,
                    status: 'pending' as const,
                    events: [],
                    expectedAt: null,
                    deliveredAt: null,
                    nextCheckAt: new Date(),
                  }),
            }
          : {}),
        ...(input.delivered
          ? {
              status: 'delivered' as const,
              deliveredAt: shipment.deliveredAt ?? new Date(),
              trackingState: 'stopped',
              trackingError: null,
            }
          : {}),
        orderId: shipment.orderId,
      })
      .where(eq(orderShipment.id, shipment.id))
      .returning()
    if (!row) ordersNotFound('Shipment not found')
    if (input.delivered || (input.itemIds !== undefined && row.status === 'delivered')) {
      await receiveArrived(tx, row.orderId)
    }
    return row
  })
}

export async function deleteShipment(shipmentId: string) {
  await db.delete(orderShipment).where(eq(orderShipment.id, shipmentId))
}

// News from the carrier

export interface ShipmentNews {
  status: ShipmentStatus
  events: ShipmentRow['events']
  expectedAt: Date | null
  deliveredAt: Date | null
  carrier: string | null
  providerCarrier: number | null
  nextCheckAt: Date
}

const TOLD_STATUSES: ShipmentStatus[] = ['pickup', 'delivered', 'problem']

/**
 * Stores what the carrier says. Items whose every parcel is delivered become received, and whoever asked for or
 * ordered an item hears about a parcel that is ready, delivered or in trouble, once per change.
 */
export async function applyShipmentNews(shipment: ShipmentRow, news: ShipmentNews): Promise<void> {
  const told = await db.transaction(async (tx) => {
    // Two parcels of one order at once: the second sees the first's delivery
    await lockPurchase(tx, shipment.orderId)
    const [current] = await tx.select().from(orderShipment).where(eq(orderShipment.id, shipment.id)).for('update')
    // Its carrier was changed while we asked: this is news about another parcel
    if (!current || current.trackingState !== 'live' || current.providerCarrier !== shipment.providerCarrier)
      return null
    await tx
      .update(orderShipment)
      .set({
        status: news.status,
        // A carrier that has forgotten the parcel does not erase what it told us before
        events: news.events.length ? news.events : current.events,
        expectedAt: news.expectedAt,
        deliveredAt: news.status === 'delivered' ? (current.deliveredAt ?? news.deliveredAt) : null,
        carrier: current.carrier ?? news.carrier,
        providerCarrier: news.providerCarrier ?? current.providerCarrier,
        nextCheckAt: news.nextCheckAt,
        ...(news.status === 'delivered' || news.status === 'expired' ? { trackingState: 'stopped' } : {}),
      })
      .where(eq(orderShipment.id, shipment.id))
    if (news.status === current.status) return null

    const items = await tx
      .select()
      .from(orderItem)
      .where(and(eq(orderItem.orderId, shipment.orderId), eq(orderItem.status, 'ordered')))
    const mine = items.filter((item) => !current.itemIds || current.itemIds.includes(item.id))
    if (news.status === 'delivered') await receiveArrived(tx, shipment.orderId)
    return TOLD_STATUSES.includes(news.status) ? mine : null
  })
  if (told?.length) await notifyPeople(told, news.status, news.carrier ?? shipment.carrier)
}

const NEWS_TITLES: Partial<Record<ShipmentStatus, string>> = {
  pickup: 'Ready to pick up',
  delivered: 'Delivered',
  problem: 'Delivery problem',
}

async function notifyPeople(items: ItemRow[], status: ShipmentStatus, carrier: string | null) {
  const byPerson = new Map<string, ItemRow[]>()
  for (const item of items) {
    for (const userId of new Set([item.requestedByUserId, item.orderedByUserId])) {
      if (userId) byPerson.set(userId, [...(byPerson.get(userId) ?? []), item])
    }
  }
  for (const [userId, theirs] of byPerson) {
    const [first, ...rest] = await openItems(theirs, userId)
    if (!first) continue
    const from = [first.storeKey ? storeName(first.storeKey) : null, carrier ? carrierName(carrier) : null]
    await notifyUser(userId, {
      type: 'order_update',
      title: `${NEWS_TITLES[status]}: ${first.name.slice(0, 120)}${rest.length ? ` and ${rest.length} more` : ''}`,
      body: from.filter(Boolean).join(' · ') || 'Orders',
      link: `/orders?item=${encodeURIComponent(first.id)}`,
      projectId: first.projectId,
    })
  }
}

/** Condition: some item of the order is still on its way. */
export const orderStillOpen = () =>
  sql`exists (select 1 from ${orderItem} where ${orderItem.orderId} = ${orderShipment.orderId} and ${orderItem.status} = 'ordered')`
